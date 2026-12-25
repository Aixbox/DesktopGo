import {
  checkScope,
  type Authority,
  type AuthorizationCheck,
  type CapabilityInfo,
  type ConfirmationScope,
  type ExecutionRequest,
  type ItemOutcome,
  type PlanDiff,
  type Refusal,
  type Result,
  type SettingsExecutor,
  type SettingDiff,
  type SettingEffect,
} from '../contracts/index'
import { ensure, PlanError, unwrap, type PlanRecord } from './journal'
import { checkLayout, checkUndoLayout, commitLayout, equal, undoLayout } from './layout'
import { operation, targets, type ActionDiff } from './planning'

export interface ActionEffect extends ItemOutcome {
  compensationRef?: string
  actual?: SettingEffect['actual']
  /** Host-only evidence: the registrar returned a saved preference and no active binding. */
  unregistered?: { key: 'launchpadShortcut' | 'searchShortcut'; saved: string }
}

export function matchesOriginalSetting(d: SettingDiff, result: ActionEffect) {
  if ((d.key === 'launchpadShortcut' || d.key === 'searchShortcut') && d.effective === null)
    return (
      result.actual === null &&
      result.unregistered?.key === d.key &&
      result.unregistered.saved === d.saved
    )
  return equal(result.actual?.[d.key], d.effective ?? d.saved)
}
export interface ActionExecutor {
  /** Recheck object version atomically; return only after reading the effective state. */
  apply(
    diff: ActionDiff,
    request: ExecutionRequest,
    beforeWrite?: () => Promise<void>
  ): Promise<Result<ActionEffect>>
  compensate(
    ref: string,
    request: ExecutionRequest,
    beforeWrite?: () => Promise<void>
  ): Promise<Result<ActionEffect>>
}
export type Direction = 'submit' | 'undo'
export interface PlanHost {
  authority: Authority
  consumeBackup?: (plan: PlanRecord['plan'], request: ExecutionRequest) => boolean
  /** Trusted final gate, not part of a serialized request, including rollback. */
  beforeWrite?: () => Promise<void>
  /** Trusted catalog/business resolver: check args, objects, effective baseline and
   * permissions again, including all affected IDs. Reject unknown capabilities.
   * For undo compare touched fields with their post-commit values, not the old baseline. */
  resolve(
    row: PlanRecord,
    diff: PlanDiff,
    direction: Direction | 'inspect',
    request: ExecutionRequest
  ): Promise<
    Result<{
      capability: CapabilityInfo
      targetIds: readonly string[]
      crossMode?: boolean
    }>
  >
  settings?: SettingsExecutor
  actions?: ActionExecutor
  /** Only a trusted host can prove the prior writer and any native calls have
   * stopped. Absence, an expired timer, or a new UI instance is not proof. */
  interrupted?(
    attempt: Readonly<{ planId: string; revision: number; direction: Direction; callId?: string }>
  ): Promise<boolean>
  /** Read the actual effect, never retry. For recovery correlate the original
   * attempt in row.approved, not just the ID of this inspection request. */
  inspect?(diff: PlanDiff, request: ExecutionRequest, row?: PlanRecord): Promise<ActionEffect>
}
export function batches(row: PlanRecord) {
  const { plan, layoutIds } = row
  const selected = plan.diffs.filter(d => plan.selectedDiffIds.includes(d.id))
  ensure(
    selected.length && (selected.length === 1 || selected.every(d => d.recovery !== 'none')),
    'confirmation-required'
  )
  const groups: PlanDiff[][] = []
  const layout = selected.filter(d => layoutIds.includes(d.id))
  const settings = selected.filter(d => d.kind === 'setting')
  const grouped = new Map<string, readonly string[]>()
  for (const group of row.atomicGroups ?? []) {
    const selectedIds = settings.filter(d => group.includes(d.id))
    ensure(selectedIds.length === 0 || selectedIds.length === group.length, 'conflict')
    for (const id of group) {
      ensure(!grouped.has(id), 'conflict')
      grouped.set(id, group)
    }
  }
  for (const d of settings) {
    const linked = grouped.get(d.id)
    if (linked) {
      const batch = settings.filter(diff => linked.includes(diff.id))
      if (batch[0] === d) groups.push(batch)
      continue
    }
    const batch = groups[groups.length - 1]
    if (batch && !grouped.has(batch[0].id) && d.risk === 'L2' && batch[0].risk === 'L2')
      batch.push(d)
    else groups.push([d])
  }
  for (const d of selected) {
    if (d.kind === 'setting') continue
    if (layoutIds.includes(d.id)) {
      if (!groups.includes(layout)) groups.push(layout)
    } else groups.push([d])
  }
  const done = new Set<string>()
  for (const d of groups.flat()) {
    ensure(d.dependsOn.every(id => done.has(id)))
    done.add(d.id)
  }
  return groups
}

export async function authorize(
  host: PlanHost,
  row: PlanRecord,
  request: ExecutionRequest,
  direction: Direction | 'inspect',
  approvals: readonly ConfirmationScope[]
) {
  const { plan, preview } = row
  const { context } = request
  ensure(
    context.mode !== 'suggest' &&
      context.callerId === plan.context.callerId &&
      context.source === plan.context.source,
    'denied'
  )
  if (direction === 'submit') ensure(equal(context, plan.context), 'conflict')
  ensure(!request.signal.aborted, 'cancelled')
  if (direction === 'submit' && row.backupRequired)
    ensure(host.consumeBackup?.(plan, request), 'confirmation-required')
  const checks = new Map<string, AuthorizationCheck>()
  if (preview && direction === 'submit') await checkLayout(preview)
  if (preview && direction === 'undo') {
    const after = row.receipts.find(r => r.layout)?.layout
    ensure(after, 'missing')
    await checkUndoLayout(preview, after)
  }
  for (const d of batches(row).flat()) {
    const resolved = unwrap(
      await host.resolve(structuredClone(row), structuredClone(d), direction, request)
    )
    const c = resolved.capability
    ensure(
      c.id === operation(d) &&
        c.risk === d.risk &&
        (d.kind !== 'action' || c.version === d.capabilityVersion),
      'unsupported-version'
    )
    ensure(
      c.recoverable === (d.recovery !== 'none') &&
        equal([...resolved.targetIds].sort(), targets(d).sort()),
      'conflict'
    )
    if (resolved.crossMode)
      ensure(context.scope.operations.includes('layout.crossMode'), 'protected')
    if (direction !== 'inspect') {
      if (d.kind === 'setting') ensure(host.settings, 'unavailable')
      else if (!row.layoutIds.includes(d.id)) ensure(host.actions, 'unavailable')
      else ensure(preview && c.recoverable, 'invalid')
    }
    const expected = plan.confirmations.find(a => a.diffIds[0] === d.id)
    const confirmation = approvals.find(a => equal(a, expected)) ?? null
    const check: AuthorizationCheck = {
      ...request,
      confirmation,
      capability: c,
      targetIds: targets(d),
      args: {
        direction,
        planId: plan.planId,
        revision: plan.revision,
        diff: d,
        crossMode: !!resolved.crossMode,
      },
    }
    const grant = current(host, check)
    if (resolved.crossMode) ensure(grant.scope.operations.includes('layout.crossMode'), 'protected')
    const automatic =
      direction === 'submit' &&
      context.source !== 'cli' &&
      !row.separateConfirmations?.includes(d.id) &&
      context.mode === 'auto' &&
      c.risk === 'L2' &&
      c.automatic &&
      c.recoverable &&
      grant.automaticOperations?.includes(c.id)
    ensure(direction === 'inspect' || confirmation || automatic, 'confirmation-required')
    checks.set(d.id, check)
  }
  ensure(!request.signal.aborted, 'cancelled')
  // Approval is a trusted UI record, not the caller's ConfirmationScope object.
  for (const check of checks.values()) if (check.confirmation) unwrap(host.authority.consume(check))
  return checks
}
export function current(host: PlanHost, check: AuthorizationCheck) {
  const { capability, context, targetIds } = check
  unwrap(checkScope(context.scope, capability.id, targetIds))
  const grant = unwrap(host.authority.current(check))
  ensure(
    grant.callerId === context.callerId && grant.version === context.authorizationVersion,
    'denied'
  )
  ensure(grant.expiresAt > host.authority.now(), 'expired')
  unwrap(checkScope(grant.scope, capability.id, targetIds))
  return grant
}
function status(row: PlanRecord, d: PlanDiff, state: ItemOutcome['state'], reason?: Refusal) {
  const outcome: ItemOutcome = {
    diffId: d.id,
    state,
    reason,
    ...(d.kind === 'setting' ? { setting: d.key } : {}),
  }
  row.plan.outcomes = [...row.plan.outcomes.filter(o => o.diffId !== d.id), outcome]
}
function effect(row: PlanRecord, d: PlanDiff, result: ActionEffect | undefined) {
  if (!result || result.diffId !== d.id) {
    status(row, d, 'manual', 'partial')
    return false
  }
  const applied = result.state === 'applied' || result.state === 'restart-required'
  if (d.recovery !== 'none' && result.compensationRef && result.state !== 'restored')
    row.receipts.push({ ids: [d.id], ref: result.compensationRef })
  if (applied && d.recovery !== 'none' && !result.compensationRef) {
    status(row, d, 'manual', 'partial')
    return false
  }
  status(row, d, result.state, result.reason)
  return applied
}
export async function applyBatch(
  host: PlanHost,
  row: PlanRecord,
  group: PlanDiff[],
  checks: Map<string, AuthorizationCheck>
) {
  const first = group[0]
  const request = checks.get(first.id)!
  for (const d of group) {
    ensure(!request.signal.aborted, 'cancelled')
    const check = checks.get(d.id)!
    const grant = current(host, check)
    if (!check.confirmation)
      ensure(grant.automaticOperations?.includes(check.capability.id), 'denied')
    if ((check.args as { crossMode: boolean }).crossMode)
      ensure(grant.scope.operations.includes('layout.crossMode'), 'protected')
  }
  let results: ActionEffect[] = []
  let failure: Refusal | undefined
  // The gate belongs to the trusted host. If it rejects before dispatch there
  // is no ambiguous native result to inspect. Compensation failures below
  // still require a manual check of the original applied effect.
  const gate = host.beforeWrite
  let refused: Refusal | undefined
  const beforeWrite = gate
    ? async () => {
        try {
          await gate()
        } catch (e) {
          refused = e instanceof PlanError ? e.reason : 'denied'
          throw e
        }
      }
    : undefined
  try {
    if (first.kind === 'setting') {
      const result = await host.settings!.apply(group as SettingDiff[], request)
      results = result.ok ? result.value : (result.partial ?? [])
      if (!result.ok) failure = result.reason
    } else if (row.layoutIds.includes(first.id)) {
      const layout = await commitLayout(row.preview!, beforeWrite)
      row.receipts.push({ ids: group.map(d => d.id), layout })
      for (const d of group) status(row, d, 'applied')
      return
    } else {
      const result = await host.actions!.apply(first, request, beforeWrite)
      if (result.ok) results = [result.value]
      else {
        failure = result.reason
        if (result.partial) results = [result.partial]
      }
    }
  } catch (e) {
    failure = e instanceof PlanError ? e.reason : 'failed'
    if (e instanceof PlanError && failure === 'failed' && row.layoutIds.includes(first.id)) {
      for (const d of group) status(row, d, 'failed', 'failed')
      throw e
    }
  }
  if (refused) {
    for (const d of group) status(row, d, 'failed', refused)
    throw new PlanError(refused)
  }
  if (failure && host.inspect) {
    for (const d of group) {
      if (results.some(value => value.diffId === d.id)) continue
      try {
        results.push(
          await host.inspect(d, { ...checks.get(d.id)!, signal: new AbortController().signal })
        )
      } catch {
        /* unknown remains manual */
      }
    }
  }
  for (const d of group) {
    const value = results.find(r => r.diffId === d.id)
    if (!value && failure && failure !== 'partial' && failure !== 'timeout' && failure !== 'failed')
      status(row, d, 'failed', failure)
    else if (!effect(row, d, value)) failure ??= 'failed'
    if (
      value &&
      d.kind === 'setting' &&
      value.state === 'applied' &&
      !equal((value as SettingEffect).actual?.[d.key], d.target)
    )
      failure ??= 'partial'
  }
  if (failure) throw new PlanError(failure)
}

export async function restore(
  host: PlanHost,
  row: PlanRecord,
  checks: Map<string, AuthorizationCheck>,
  rollback: boolean
) {
  for (const receipt of [...row.receipts].reverse()) {
    const diffs = row.plan.diffs.filter(d => receipt.ids.includes(d.id))
    const first = diffs[0]
    const check = checks.get(first.id)!
    const request = rollback ? { ...check, signal: new AbortController().signal } : check
    try {
      if (!rollback) {
        ensure(!request.signal.aborted, 'cancelled')
        for (const d of diffs) current(host, checks.get(d.id)!)
      }
      if (receipt.layout) await undoLayout(row.preview!, receipt.layout, host.beforeWrite)
      else {
        const result = unwrap<ActionEffect>(
          first.kind === 'setting'
            ? await host.settings!.compensate(receipt.ref!, request)
            : await host.actions!.compensate(receipt.ref!, request, host.beforeWrite)
        )
        ensure(result.state === 'restored' && result.diffId === first.id, 'partial')
        if (first.kind === 'setting') ensure(matchesOriginalSetting(first, result), 'partial')
      }
      for (const d of diffs) status(row, d, 'restored')
      row.receipts = row.receipts.filter(r => r !== receipt)
    } catch (e) {
      for (const d of diffs) status(row, d, 'manual', e instanceof PlanError ? e.reason : 'partial')
    }
  }
  return !row.plan.outcomes.some(o => o.state === 'manual')
}
