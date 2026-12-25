import { getVersion } from '@tauri-apps/api/app'
import { int, obj, opt, str } from '@earendil-works/pi-schema'
import {
  getAiModelOptions,
  isAiConfigReady,
  loadAiConfig,
  withAiConfigWrite,
  type AiConfigWriter,
  withAiReasoning,
  type AiConfig,
} from '../../../../lib/aiConfigStore'
import { resolveModelProfile } from '../../../../lib/aiModelProfile'
import {
  checkForAppUpdate,
  getUpdaterConfigurationStatus,
  installAppUpdate,
  type UpdateIdentity,
} from '../../../../lib/updater'
import {
  checkScope,
  refuse,
  success,
  type Authority,
  type CapabilityRegistry,
  type ExecutionRequest,
  type OperationContext,
  type PlanDiff,
  type Result,
} from '../../contracts/index'

const desktop = {
  version: getVersion,
  updater: getUpdaterConfigurationStatus,
  check: checkForAppUpdate,
  install: installAppUpdate,
  load: loadAiConfig,
  write: withAiConfigWrite,
}
export type ModelUpdatePorts = typeof desktop
const app = 'desktopgo.update'
const ai = 'desktopgo.model'
const base = {
  version: 1,
  dependencies: [],
  previewable: false,
  recoverable: false,
  risk: 'L0',
} as const
const update = { ...base, objectTypes: [app] } as const
const model = { ...base, objectTypes: [ai] } as const
export const modelUpdateCapabilities = {
  version: {
    ...update,
    id: 'product.version',
    aliases: ['当前版本', 'version'],
    description: '本地版本和更新状态 / Installed version and updater status',
  },
  check: {
    ...update,
    id: 'product.checkUpdate',
    aliases: ['检查更新', '更新说明', 'release notes'],
    description: '连接更新服务检查版本 / Contact the updater for releases',
  },
  models: {
    ...model,
    id: 'product.models',
    aliases: ['模型能力', '模型参数', 'configured models'],
    description: '本机模型选项（未联网验证） / Configured models, not live-tested',
  },
  install: {
    ...update,
    id: 'product.installUpdate',
    risk: 'L4',
    previewable: true,
    aliases: ['安装更新', 'install update'],
    description: '本人确认下载和安装，可能重启 / Confirm download and installation; may restart',
  },
  switch: {
    ...model,
    id: 'product.switchModel',
    risk: 'L3',
    previewable: true,
    aliases: ['切换模型', 'switch model'],
    description: '单独确认更改后续请求使用的模型 / Confirm model change for future requests',
  },
} as const
const caps = modelUpdateCapabilities
export const modelUpdateCoverage = Object.values(caps).map(c => ({
  id: c.id,
  ui: c.objectTypes[0] === app ? 'UpdatePanel' : 'AiModelList',
  ai: true,
  external: 'DesktopGo CLI',
  risk: c.risk,
  acceptance: 'OPS-02',
  priority: 'A9',
  permission: c.risk === 'L0' ? 'task-scope' : 'individual-local-confirmation',
}))

// Keep only an internal change detector in pending proposals, never a credential copy.
async function fingerprint(config: AiConfig) {
  const bytes = new TextEncoder().encode(JSON.stringify(config))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
}
function publicModel(id: string, config: AiConfig) {
  return (
    /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}(?:\/[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79})?$/.test(id) &&
    !/(?:^|\/)(?:sk-|key-|token-|localhost|\d+\.\d+\.\d+\.)/i.test(id) &&
    ![config.apiKey, config.baseUrl, config.customPrompt, new URL(config.baseUrl).hostname].some(
      value => value.trim() && id.includes(value.trim())
    )
  )
}
function profile(config: AiConfig, id: string) {
  const next = withAiReasoning({ ...config, model: id })
  const { contextWindow, maxTokens, reasoning, source } = resolveModelProfile(next)
  return {
    id,
    contextWindow,
    outputLimit: maxTokens,
    reasoning: reasoning ?? null,
    source,
    effort: next.reasoningEffort,
  }
}
export type ModelPage = {
  current: ReturnType<typeof profile> | null
  options: ReturnType<typeof profile>[]
  snapshot: string | null
  next: number | null
}
export type Release = { current: string; version: string; notes: string; snapshot: string }
export type UpdateStatus = {
  current: string
  configured: boolean
  release: Release | null
  checked: boolean
}
export type ModelUpdateChange = { snapshot: string; target: string }
type Snapshot = { owner: string; expires: number } & (
  | { kind: 'install'; current: string; candidate: UpdateIdentity }
  | { kind: 'switch'; before: string; fingerprint: number[]; options: string[] }
)
const versionOk = (value: string) => /^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.+-]{1,60})?$/.test(value)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const owner = (c: OperationContext) =>
  JSON.stringify([
    c.taskId,
    c.sessionId,
    c.callerId,
    c.source,
    c.authorizationVersion,
    c.baseline,
    c.mode,
  ])
const parameters = obj({
  snapshot: str({ minLength: 36, maxLength: 36 }),
  target: str({ minLength: 1, maxLength: 161 }),
})

// Serialize cooperating windows and reject overlapping writes rather than queuing approvals.
let active = false
async function exclusive<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
  if (active) return refuse('conflict')
  active = true
  try {
    if (globalThis.navigator?.locks)
      return await navigator.locks.request(
        'desktopgo-product-update',
        { ifAvailable: true },
        lock => (lock ? run() : refuse('conflict'))
      )
    return await run()
  } finally {
    active = false
  }
}

/** Only the trusted application registers these ports. Authority.consume must match the
 * exact snapshot + target, caller, task, revision and single diff against local approval.
 * Grant product.checkUpdate only for an explicit update check (not web search permission). */
export function registerModelUpdateCapabilities(
  registry: CapabilityRegistry,
  authority: Authority,
  ports: ModelUpdatePorts = desktop,
  beforeWrite?: () => Promise<void>
) {
  let disposed = false
  const snapshots = new Map<string, Snapshot>()
  function remember(data: Snapshot) {
    for (const [id, row] of snapshots)
      if (row.expires <= authority.now() || (row.owner === data.owner && row.kind === data.kind))
        snapshots.delete(id)
    if (snapshots.size >= 32) snapshots.delete(snapshots.keys().next().value!)
    const id = crypto.randomUUID()
    snapshots.set(id, data)
    return id
  }
  function live(request: ExecutionRequest, cap: (typeof caps)[keyof typeof caps], args: unknown) {
    const { context, signal } = request
    if (disposed || signal.aborted) return refuse('cancelled')
    const targetIds = cap.objectTypes
    const grant = authority.current({ ...request, capability: cap, targetIds, args })
    if (!grant.ok) return refuse(grant.reason)
    if (
      grant.value.callerId !== context.callerId ||
      grant.value.version !== context.authorizationVersion
    )
      return refuse('denied')
    if (!(grant.value.expiresAt > authority.now())) return refuse('expired')
    return checkScope(grant.value.scope, cap.id, targetIds)
  }
  async function status(check: boolean, request: ExecutionRequest): Promise<Result<UpdateStatus>> {
    const current = await ports.version()
    if (!versionOk(current)) return refuse('unavailable')
    const config = await ports.updater()
    const cap = check ? caps.check : caps.version
    const allowed = live(request, cap, {})
    if (!allowed.ok) return allowed
    if (config.currentVersion !== current) return refuse('conflict')
    if (!check || !config.configured)
      return success({ current, configured: config.configured, release: null, checked: false })
    const result = await ports.check()
    const after = live(request, cap, {})
    if (!after.ok) return after
    if (!result.configured || result.currentVersion !== current) return refuse('unavailable')
    if (!result.available)
      return success({ current, configured: true, release: null, checked: true })
    const info = result.update
    if (
      !info ||
      !versionOk(info.version) ||
      !result.candidate?.candidateId ||
      result.candidate.version !== info.version ||
      info.currentVersion !== current ||
      // DesktopGo reports os-arch while the plugin's nested info may only contain os.
      result.target !== config.target
    )
      return refuse('conflict')
    const snapshot = remember({
      kind: 'install',
      owner: owner(request.context),
      expires: authority.now() + 300000,
      current,
      candidate: structuredClone(result.candidate),
    })
    // Plain text only. Never forward endpoints, diagnostics or clickable links.
    const notes = (info.body ?? '')
      .replace(/(?:https?:\/\/|sk-|bearer\s+|(?:api[_-]?key|token)\s*[:=]\s*)\S+/gi, '[…]')
      .slice(0, 4000)
    return success({
      current,
      configured: true,
      checked: true,
      release: { current, version: info.version, notes, snapshot },
    })
  }
  function preview(
    kind: 'install' | 'switch',
    args: ModelUpdateChange,
    context: OperationContext
  ): Result<PlanDiff> {
    const row = snapshots.get(args.snapshot)
    if (!row || row.expires <= authority.now()) return refuse('expired')
    if (row.kind !== kind || row.owner !== owner(context)) return refuse('conflict')
    const before = row.kind === 'install' ? row.current : row.before
    if (
      before === args.target ||
      !(row.kind === 'install'
        ? row.candidate.version === args.target
        : row.options.includes(args.target))
    )
      return refuse('invalid')
    const cap = caps[kind]
    return success({
      kind: 'action',
      id: `${kind}:${args.snapshot}:${args.target}`,
      capabilityId: cap.id,
      capabilityVersion: 1,
      targetIds: [...cap.objectTypes],
      risk: cap.risk,
      preview: 'description',
      recovery: 'none',
      dependsOn: [],
      before,
      after: args.target,
    })
  }
  function registerWrite(kind: 'install' | 'switch') {
    const cap = caps[kind]
    return registry.register({
      ...cap,
      parameters,
      resolve(args, context) {
        const diff = preview(kind, args, context)
        return diff.ok ? success(cap.objectTypes) : refuse(diff.reason)
      },
      async execute(args, request): Promise<Result<unknown>> {
        const diff = preview(kind, args, request.context)
        if (!diff.ok) return diff
        if (!same(request.confirmation?.diffIds, [diff.value.id]))
          return refuse('confirmation-required')
        const row = snapshots.get(args.snapshot)!
        snapshots.delete(args.snapshot)
        const guard = () =>
          row.expires <= authority.now() ? refuse('expired') : live(request, cap, args)
        if (row.kind === 'switch')
          return ports.write(writer =>
            switchModel(writer, row.fingerprint, args.target, guard, beforeWrite)
          )
        return exclusive<unknown>(async () => {
          // Native code compares and consumes the original candidate under its pending-slot lock.
          await beforeWrite?.()
          const ready = guard()
          if (!ready.ok) return ready
          try {
            await ports.install(row.candidate)
          } catch (error) {
            if (error === 'update-candidate-changed') return refuse('conflict')
            return {
              ok: false,
              reason: 'partial',
              partial: { state: 'manual', settings: 'update' },
            }
          }
          return success({ state: 'restart-required', version: row.candidate.version })
        })
      },
    })
  }
  const remove = [
    registry.register({
      ...caps.version,
      parameters: obj({}),
      resolve: () => success([app]),
      execute: (_, req) => status(false, req),
    }),
    registry.register({
      ...caps.check,
      parameters: obj({}),
      resolve: () => success([app]),
      execute: (_, req) => exclusive(() => status(true, req)),
    }),
    registry.register({
      ...caps.models,
      parameters: obj({ offset: opt(int({ minimum: 0, maximum: 100000 })) }),
      resolve: () => success([ai]),
      async execute(args, req): Promise<Result<ModelPage>> {
        const config = await ports.load()
        const baseline = await fingerprint(config)
        const allowed = live(req, caps.models, args)
        if (!allowed.ok) return allowed
        if (
          !config.enabled ||
          !isAiConfigReady(config) ||
          !URL.canParse(config.baseUrl) ||
          !/^https?:$/i.test(new URL(config.baseUrl).protocol) ||
          !publicModel(config.model, config)
        )
          return success({ current: null, options: [], snapshot: null, next: null })
        const ids = getAiModelOptions(config).filter(
          id => id !== config.model && publicModel(id, config)
        )
        const start = args.offset ?? 0
        const options = ids.slice(start, start + 10)
        const snapshot = options.length
          ? remember({
              kind: 'switch',
              owner: owner(req.context),
              expires: authority.now() + 300000,
              before: config.model,
              fingerprint: baseline,
              options,
            })
          : null
        return success({
          current: profile(config, config.model),
          options: options.map(id => profile(config, id)),
          snapshot,
          next: start + 10 < ids.length ? start + 10 : null,
        })
      },
    }),
    registerWrite('switch'),
    registerWrite('install'),
  ]
  return {
    preview,
    cancel: (snapshot: string) => snapshots.delete(snapshot),
    dispose() {
      disposed = true
      snapshots.clear()
      remove.forEach(fn => fn())
    },
  }
}

async function switchModel(
  ports: AiConfigWriter,
  baseline: number[],
  target: string,
  guard: () => Result<null>,
  beforeWrite?: () => Promise<void>
): Promise<Result<unknown>> {
  const before = await ports.load()
  if (!same(await fingerprint(before), baseline)) return refuse('conflict')
  const current = await ports.load()
  if (!same(current, before)) return refuse('conflict')
  if (!getAiModelOptions(current).includes(target)) return refuse('conflict')
  const next = withAiReasoning({ ...current, model: target })
  await beforeWrite?.()
  const allowed = guard()
  if (!allowed.ok) return allowed
  let saved = false
  try {
    await ports.save(next)
    saved = true
  } catch {
    /* store.set may have succeeded before store.save failed */
  }
  const manual = {
    ok: false,
    reason: 'partial',
    partial: { state: 'manual', settings: 'ai' },
  } as const
  try {
    const actual = await ports.load()
    if (same(actual, before)) return { ok: false, reason: 'failed', partial: { state: 'skipped' } }
    if (!same(actual, next)) return manual // Never overwrite a concurrent edit.
    if (saved) return success({ state: 'applied', current: profile(actual, actual.model) })
    const rollback = before
    if (!same(await ports.load(), next)) return manual
    await beforeWrite?.()
    if (!guard().ok) return manual
    await ports.save(rollback)
    if (same(await ports.load(), rollback))
      return { ok: false, reason: 'failed', partial: { state: 'restored' } }
  } catch {
    /* uncertain persistence; do not retry */
  }
  return manual
}
