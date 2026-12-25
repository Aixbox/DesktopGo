import type { CapabilityRegistry, OperationContext, PlanRef } from '../contracts'
import { publicValue } from './privacy'

/** W08 supplies only verified user constraints and the currently selected local revision.
 * Not a transcript, model tool, serialized session field or source of authority. */
export interface ContinuationInput {
  readOperation: string
  version: number
  targetIds: readonly string[]
  constraints: readonly string[]
  plan?: PlanRef
}
export interface PiContinuation {
  forget(): void
}
interface Saved {
  registry: CapabilityRegistry
  origin: OperationContext
  input: ContinuationInput
}
const saved = new WeakMap<PiContinuation, Saved>()

// A serialized/replayed object cannot reconstitute this host-local handle. On
// reopen W08 must validate the current draft and the original scope again.
export function remember(
  registry: CapabilityRegistry,
  origin: OperationContext,
  input: ContinuationInput
): PiContinuation {
  const handle = {
    forget: () => {
      saved.delete(handle)
    },
  }
  const { readOperation, version, targetIds, constraints, plan } = input
  const validId = (id: string) => typeof id === 'string' && id.length > 0 && id.length <= 160
  if (
    !validId(readOperation) ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    !Array.isArray(targetIds) ||
    !targetIds.length ||
    !targetIds.every(validId) ||
    !Array.isArray(constraints) ||
    constraints.length > 8 ||
    !constraints.every(
      text => typeof text === 'string' && text.length <= 180 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)
    ) ||
    constraints.join('').length > 600 ||
    (!constraints.length && !plan) ||
    (plan && (!validId(plan.planId) || !Number.isSafeInteger(plan.revision) || plan.revision < 0))
  )
    return handle
  saved.set(handle, {
    registry,
    origin: structuredClone(origin),
    input: {
      readOperation,
      version,
      targetIds: [...targetIds],
      constraints: [...constraints],
      plan: plan ? { planId: plan.planId, revision: plan.revision } : undefined,
    },
  })
  return handle
}

function sameIds(a: readonly string[], b: readonly string[]) {
  if (a.length !== b.length) return false
  const sorted = [...a].sort()
  return [...b].sort().every((id, index) => id === sorted[index])
}
function sameScope(a: OperationContext, b: OperationContext) {
  return (
    a.sessionId === b.sessionId &&
    a.callerId === b.callerId &&
    a.source === b.source &&
    a.mode === b.mode &&
    a.layoutMode === b.layoutMode &&
    a.containerId === b.containerId &&
    a.baseline === b.baseline &&
    a.authorizationVersion === b.authorizationVersion &&
    a.locked === b.locked &&
    sameIds(a.selectedIds, b.selectedIds) &&
    sameIds(a.scope.allowedIds, b.scope.allowedIds) &&
    sameIds(a.scope.protectedIds, b.scope.protectedIds) &&
    sameIds(a.scope.operations, b.scope.operations)
  )
}

export function continuationText(
  handle: PiContinuation,
  registry: CapabilityRegistry,
  context: OperationContext,
  secret: string,
  granted: (input: ContinuationInput) => boolean
) {
  const record = saved.get(handle)
  if (
    !record ||
    record.registry !== registry ||
    !sameScope(record.origin, context) ||
    !granted(record.input)
  )
    return ''
  const { plan, constraints } = record.input
  const data = { constraints, plan }
  if (!publicValue(data, context.scope.protectedIds, secret)) return ''
  return `\n同范围的用户限制与未应用方案引用（不代表授权，最新要求优先）：${JSON.stringify(data)}`
}
