import { compile, type Schema, type Static } from '@earendil-works/pi-schema'
import type { LaunchpadGridViewMode } from '../../../types'

export const AI_CONTRACT_VERSION = 1 as const
export type Risk = 'L0' | 'L1' | 'L2' | 'L3' | 'L4'
export type Refusal =
  | 'denied'
  | 'protected'
  | 'expired'
  | 'confirmation-required'
  | 'conflict'
  | 'unavailable'
  | 'invalid'
  | 'missing'
  | 'partial'
  | 'cancelled'
  | 'failed'
  | 'budget'
  | 'timeout'
  | 'unsupported-version'
export type Result<T> = { ok: true; value: T } | { ok: false; reason: Refusal; partial?: T }
export const success = <T>(value: T) => ({ ok: true as const, value })
export const refuse = (reason: Refusal) => ({ ok: false as const, reason })

/** Opaque app-issued snapshot key covering relevant layout/settings/resource versions. */
export interface OperationContext {
  taskId: string
  sessionId: string
  callerId: string
  source:
    | 'launchpad'
    | 'selection'
    | 'library'
    | 'settings'
    | 'chat'
    | 'cli'
    | 'automation'
    | 'scene'
  mode: 'suggest' | 'collaborate' | 'auto'
  layoutMode: LaunchpadGridViewMode
  containerId: string | null
  selectedIds: readonly string[]
  locked: boolean
  scope: Scope
  baseline: string
  authorizationVersion: number
}
/** Fully resolved stable object IDs (including containers/settings); [] never means all. */
export interface Scope {
  allowedIds: readonly string[]
  protectedIds: readonly string[]
  operations: readonly string[]
}
export interface PlanRef {
  planId: string
  revision: number
}
export interface ConfirmationScope extends PlanRef {
  diffIds: readonly string[]
  targetIds: readonly string[]
  risk: Risk
}
export interface CapabilityInfo {
  id: string
  version: number
  description: string
  aliases: readonly string[]
  objectTypes: readonly string[]
  dependencies: readonly string[]
  risk: Risk
  previewable: boolean
  recoverable: boolean
  /** Absence denies unattended use. Only L2 reversible actions can opt in. */
  automatic?: boolean
}
/** Only these fields cross the model/CLI input boundary. One capability per operation. */
export interface CapabilityCall {
  id: string
  version: number
  args: unknown
}
export interface ExecutionRequest {
  context: OperationContext
  callId: string
  /** Resolved by host from immutable local revision, never from model arguments. */
  confirmation: ConfirmationScope | null
  signal: AbortSignal
}
export interface AuthorizationCheck extends ExecutionRequest {
  capability: CapabilityInfo
  targetIds: readonly string[]
  args: unknown
}
export interface Grant {
  callerId: string
  version: number
  expiresAt: number
  /** Explicit time-limited automatic operations; omitted = none. */
  automaticOperations?: readonly string[]
  scope: Scope
}
/** Trusted local ports only. Re-read revocation, baseline and object state here. For approval,
 * atomically match and consume the exact request (including args, task, revision and diff)
 * against trusted UI records; L3 isolated, L4 native per action. Never expose as tools. */
export interface Authority {
  current(check: AuthorizationCheck): Result<Grant>
  consume(check: AuthorizationCheck): Result<null>
  now(): number
}
export interface Capability<S extends Schema, T> extends CapabilityInfo {
  parameters: S
  /** Pure business validation; include every affected object, not just the source. */
  resolve(args: Static<S>, context: OperationContext): Result<readonly string[]>
  /** Recheck invariants atomically at real business write. Return only public data. */
  execute(args: Static<S>, request: ExecutionRequest): Promise<Result<T>>
}

export function checkScope(scope: Scope, id: string, targets: readonly string[]): Result<null> {
  if (targets.some(t => scope.protectedIds.includes(t))) return refuse('protected')
  if (!scope.operations.includes(id) || targets.some(t => !t || !scope.allowedIds.includes(t)))
    return refuse('denied')
  return success(null)
}

function authorize(
  check: AuthorizationCheck,
  authority: Authority,
  execute: boolean
): Result<null> {
  const { context, capability: c, targetIds, confirmation } = check
  if (context.mode === 'suggest' && c.risk !== 'L0') return refuse('denied')
  const local = checkScope(context.scope, c.id, targetIds)
  if (!local.ok) return local
  const current = authority.current(check)
  if (!current.ok) return refuse(current.reason)
  const grant = current.value
  if (grant.callerId !== context.callerId || grant.version !== context.authorizationVersion)
    return refuse('denied')
  if (!(grant.expiresAt > authority.now())) return refuse('expired')
  const allowed = checkScope(grant.scope, c.id, targetIds)
  if (!allowed.ok) return allowed
  if (c.risk === 'L0' || c.risk === 'L1') return success(null)
  if (!targetIds.length) return refuse('missing')
  if (
    c.risk === 'L2' &&
    c.recoverable &&
    c.automatic &&
    grant.automaticOperations?.includes(c.id) &&
    context.mode === 'auto' &&
    context.source !== 'cli'
  )
    return success(null)
  if (!confirmation) return refuse('confirmation-required')
  if (
    confirmation.risk !== c.risk ||
    !confirmation.planId ||
    !confirmation.diffIds.length ||
    confirmation.targetIds.length !== targetIds.length ||
    !targetIds.every(t => confirmation.targetIds.includes(t))
  )
    return refuse('conflict')
  return execute ? authority.consume(check) : success(null)
}

/** One host instance, shared by Pi, CLI, scenes and automation. No global default tools.
 * validate never consumes approvals or executes. Only host creates ExecutionRequest. */
export function createCapabilityRegistry(authority: Authority) {
  type Entry = {
    info: CapabilityInfo & { parameters: Schema }
    run: (args: unknown, request: ExecutionRequest, execute: boolean) => Promise<Result<unknown>>
  }
  const entries = new Map<string, Entry>()
  function register<S extends Schema, T>(capability: Capability<S, T>) {
    const { resolve, execute, parameters, ...meta } = capability
    if (!meta.id || entries.has(meta.id)) throw new Error('Invalid or duplicate capability')
    const validator = compile(parameters)
    const info = { ...meta, parameters }
    entries.set(info.id, {
      info,
      async run(input, request, commit) {
        if (request.signal.aborted) return refuse('cancelled')
        const args = structuredClone(input)
        if (!validator.check(args)) return refuse('invalid')
        const result = resolve(args, request.context)
        if (!result.ok) return refuse(result.reason)
        const targetIds = [...new Set(result.value)]
        const allowed = authorize(
          { ...request, capability: meta, targetIds, args },
          authority,
          commit
        )
        if (!allowed.ok) return refuse(allowed.reason)
        if (!commit) return success(targetIds)
        if (request.signal.aborted) return refuse('cancelled')
        return execute(args, request)
      },
    })
    return () => {
      if (entries.get(info.id)?.info === info) entries.delete(info.id)
    }
  }
  function available(id: string, ancestors: string[] = []): boolean {
    const entry = entries.get(id)
    return (
      !!entry &&
      !ancestors.includes(id) &&
      entry.info.dependencies.every(dep => available(dep, [...ancestors, id]))
    )
  }
  async function run(
    call: CapabilityCall,
    request: ExecutionRequest,
    commit: boolean
  ): Promise<Result<unknown>> {
    try {
      const entry = entries.get(call.id)
      if (!entry || !available(call.id)) return refuse('unavailable')
      if (entry.info.version !== call.version) return refuse('unsupported-version')
      return await entry.run(call.args, request, commit)
    } catch {
      return refuse('failed')
    }
  }
  return {
    register,
    list: () =>
      Array.from(entries.values(), ({ info }) => ({
        ...structuredClone(info),
        unavailableReason: available(info.id) ? null : ('unavailable' as const),
      })),
    validate: (call: CapabilityCall, request: ExecutionRequest) => run(call, request, false),
    execute: (call: CapabilityCall, request: ExecutionRequest) => run(call, request, true),
  }
}
export type CapabilityRegistry = ReturnType<typeof createCapabilityRegistry>
