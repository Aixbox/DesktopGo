import type { AgentTool, AgentOptions } from '@earendil-works/pi-agent-core'
import { int, obj, opt, str } from '@earendil-works/pi-schema'
import {
  checkScope,
  createCapabilityRegistry,
  refuse,
  success,
  type Authority,
  type CapabilityInfo,
  type CapabilityRegistry,
  type ExecutionRequest,
  type OperationContext,
  type Refusal,
  type Result,
} from '../contracts/index'
import type { OrganizeSnapshot } from '../organizePlan'
import {
  continuationText,
  remember,
  type ContinuationInput,
  type PiContinuation,
} from './continuation'
import { assertPublicSnapshot, publicValue, snapshotIds } from './privacy'

export interface PiBinding {
  context: OperationContext
  registry: CapabilityRegistry
  authority: Authority
  /** Re-read before each dispatch. W06 separately authorizes provider and query IDs. */
  budget?: (kind: 'model' | 'tool', id: string) => boolean
  /** Invalidate/revise external unconfirmed plans synchronously. */
  restrict?: (context: OperationContext) => void
  /** Optional host-issued continuation, invalid outside its original scope. */
  continuation?: PiContinuation
  /** Only already-scoped public knowledge, never raw documents. */
  references?: (context: OperationContext) => string[]
}

export function createPiHost(authority: Authority) {
  const registry = createCapabilityRegistry(authority)
  return {
    registry,
    register: registry.register,
    remember: (origin: OperationContext, input: ContinuationInput) =>
      remember(registry, origin, input),
    bind(
      context: OperationContext,
      options: Omit<PiBinding, 'authority' | 'context' | 'registry'> = {}
    ): PiBinding {
      return { ...options, registry, authority, context: structuredClone(context) }
    },
  }
}

const readers = new Set([
  'icons_list',
  'search_icons',
  'get_current_draft',
  'get_layout',
  'validate_layout',
  'get_user_preferences',
])
export function legacyInfo(tool: AgentTool): CapabilityInfo {
  const read = readers.has(tool.name)
  return {
    id: tool.name,
    version: 1,
    description: tool.description,
    aliases: [tool.label],
    objectTypes: ['layout'],
    dependencies: [],
    risk: read ? 'L0' : 'L1',
    recoverable: true,
    previewable: !read,
  }
}
const search = 'discover_tools'
const reply = (details: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(details) }],
  details,
})
const failure = (reason: Refusal) => ({
  content: [{ type: 'text' as const, text: reason }],
  details: refuse(reason),
  isError: true,
})
interface Options {
  binding?: PiBinding
  signal: AbortSignal
  callId: () => string | undefined
  legacy: AgentTool[]
  compact: boolean
  layout: boolean
  secret: string
  load: () => Promise<OrganizeSnapshot>
}

export function checkAccess(
  binding: PiBinding,
  request: ExecutionRequest,
  info: CapabilityInfo,
  ids: string[],
  args: unknown
): Result<null> {
  const { context, signal } = request
  if (signal.aborted) return refuse('cancelled')
  if (info.risk !== 'L0' && info.risk !== 'L1') return refuse('confirmation-required')
  if (context.mode === 'suggest' && info.risk !== 'L0') return refuse('denied')
  const local = checkScope(context.scope, info.id, ids)
  if (!local.ok) return local
  try {
    const grant = binding.authority.current({ ...request, capability: info, targetIds: ids, args })
    if (!grant.ok) return refuse(grant.reason)
    const g = grant.value
    if (g.version !== context.authorizationVersion || g.callerId !== context.callerId)
      return refuse('denied')
    if (!(g.expiresAt > binding.authority.now())) return refuse('expired')
    return checkScope(g.scope, info.id, ids)
  } catch {
    return refuse('denied')
  }
}

export function createCatalog(options: Options) {
  const { binding, signal } = options
  const context = binding?.context
  const legacy = new Map(options.legacy.map(tool => [tool.name, tool]))
  const loaded = new Map<string, AgentTool>()
  const names = new Map<string, string>()
  const failures = new Set<string>()
  const results = new Map<string, () => boolean>()
  const drafts = new Map<string, () => boolean>()
  let revision = 0
  let prepared = -1
  let active: CapabilityInfo | undefined
  let targets: string[] = []
  let turn = 0
  let snapshot: OrganizeSnapshot | undefined
  function request(): ExecutionRequest {
    return {
      signal,
      context: context!,
      confirmation: null,
      callId: options.callId() ?? crypto.randomUUID(),
    }
  }
  function allowed(info: CapabilityInfo, ids: string[] = [], args: unknown = {}): Result<null> {
    if (signal.aborted) return refuse('cancelled')
    if (info.risk !== 'L0' && info.risk !== 'L1') return refuse('confirmation-required')
    if (!binding || !context) return options.layout ? success(null) : refuse('denied')
    return checkAccess(binding, request(), info, ids, args)
  }
  function entries() {
    const items = (options.layout ? options.legacy : []).map(tool => ({
      ...legacyInfo(tool),
      parameters: tool.parameters,
      unavailableReason: null,
    }))
    return [
      ...items,
      ...(binding?.registry.list() ?? []).filter(i => !legacy.has(i.id) && i.id !== search),
    ].filter(i => allowed(i).ok)
  }
  function nameOf(id: string) {
    if (legacy.has(id)) return id
    if (!names.has(id)) names.set(id, `cap_${names.size + 1}`)
    return names.get(id)!
  }
  function idOf(name: string) {
    return legacy.has(name) || name === search
      ? name
      : ([...names].find(([, alias]) => alias === name)?.[0] ?? 'unknown')
  }
  function checkActive() {
    if (!active || prepared !== revision || !allowed(active, targets).ok) throw new Error('denied')
  }
  async function load() {
    checkActive()
    snapshot ??= await options.load()
    assertPublicSnapshot(snapshot)
    targets = snapshotIds(snapshot)
    checkActive()
    return snapshot
  }
  const discovery: AgentTool = {
    name: search,
    label: '查找能力',
    description:
      'Find and load tools by purpose, ID or alias. Empty query lists allowed actions. Follow nextCursor.',
    parameters: obj({ query: opt(str()), cursor: opt(int()) }),
    async execute(_, input) {
      const args = input as { query?: string; cursor?: number }
      const query = args.query?.trim().toLowerCase() ?? ''
      const cursor = args.cursor ?? 0
      if (cursor < 0 || query.length > 200) return reply(refuse('invalid'))
      const matches = entries().filter(
        i =>
          !query ||
          [i.id, ...i.aliases, i.description, ...i.objectTypes].some(
            field =>
              field && (field.toLowerCase().includes(query) || query.includes(field.toLowerCase()))
          )
      )
      const page = matches.slice(cursor, cursor + (options.compact ? 2 : 6))
      if (options.compact) loaded.clear()
      const items = page.map(info => {
        const { id, version, description, risk, unavailableReason, previewable, recoverable } = info
        const name = nameOf(id)
        if (!unavailableReason)
          loaded.set(
            name,
            legacy.get(id) ?? {
              name,
              label: id,
              description,
              parameters: info.parameters,
              async execute(_, args) {
                checkActive()
                const result = await binding!.registry.execute({ id, version, args }, request())
                return reply(result.ok ? result : refuse(result.reason))
              },
            }
          )
        return {
          name,
          id,
          version,
          description: description.slice(0, 120),
          risk,
          unavailableReason,
          previewable,
          recoverable,
        }
      })
      const next = cursor + page.length
      return reply({ items, nextCursor: next < matches.length ? next : null })
    },
  }
  function tools() {
    const result = new Map([[search, discovery]])
    const available = entries().filter(i => !i.unavailableReason)
    for (const info of available) {
      const name = nameOf(info.id)
      const tool =
        loaded.get(name) ??
        (options.layout &&
        (!options.compact ||
          ['icons_list', 'get_layout', 'organize_icons', 'validate_layout'].includes(name))
          ? legacy.get(name)
          : undefined)
      if (tool) result.set(name, tool)
    }
    return [...result.values()]
  }
  const before: NonNullable<AgentOptions['beforeToolCall']> = async ({ toolCall, args }) => {
    const block = (reason: Refusal) => ({ block: true, reason })
    prepared = revision
    active = undefined
    targets = []
    const id = idOf(toolCall.name)
    if (turn !== revision || signal.aborted) return block('cancelled')
    if (binding?.budget && !binding.budget('tool', id)) return block('budget')
    if (!publicValue(toolCall.arguments, context?.scope.protectedIds ?? [], options.secret))
      return block('protected')
    if (id === search) return
    const info = entries().find(i => i.id === id)
    if (!info || info.unavailableReason) return block('denied')
    active = info
    if (legacy.has(id)) {
      await load()
      return
    }
    if (failures.has(JSON.stringify([id, args]))) return block('invalid')
    const result = await binding!.registry.validate(
      { id, version: info.version, args: toolCall.arguments },
      request()
    )
    if (!result.ok) return block(result.reason)
    targets = result.value as string[]
    if (prepared !== revision) return block('cancelled')
  }
  const after: NonNullable<AgentOptions['afterToolCall']> = async ({
    toolCall,
    args,
    result,
    isError,
  }) => {
    if (signal.aborted || prepared !== revision) return failure('cancelled')
    if (active) {
      const check = allowed(active, targets, args)
      if (!check.ok) return failure(check.reason)
    }
    if (isError) return
    if (result.details?.ok === false) {
      failures.add(JSON.stringify([idOf(toolCall.name), args]))
      return failure(result.details.reason)
    }
    if (
      !result.details ||
      !publicValue(result.details, context?.scope.protectedIds ?? [], options.secret)
    )
      return failure('protected')
    if (active) {
      const info = active,
        ids = targets,
        epoch = revision
      const granted = () => epoch === revision && allowed(info, ids, args).ok
      results.set(toolCall.id, granted)
      if (legacy.has(info.id) && info.risk === 'L1') drafts.set(info.id, granted)
    }
  }
  return {
    continuation() {
      if (!binding?.continuation || !context || revision) return ''
      return continuationText(
        binding.continuation,
        binding.registry,
        context,
        options.secret,
        input => {
          const info = entries().find(
            item => item.id === input.readOperation && item.version === input.version
          )
          return (
            !!info &&
            !info.unavailableReason &&
            info.risk === 'L0' &&
            allowed(info, [...input.targetIds], input.plan ? { ...input.plan } : {}).ok
          )
        }
      )
    },
    canReplay: (id: string) => results.get(id)?.() ?? true,
    canReturnDraft: () => [...drafts.values()].every(check => check()),
    tools,
    before,
    after,
    load,
    checkActive,
    idOf,
    begin: () => {
      turn = revision
    },
    invalidate: () => {
      revision++
      loaded.clear()
      drafts.clear()
      failures.clear()
    },
  }
}
