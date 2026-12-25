import { createCanonicalLayoutSnapshot } from '../../icon-grid/domain/canonicalLayout'
import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import {
  success,
  type ChangePlan,
  type ExecutionRequest,
  type ItemOutcome,
  type PlanDiff,
  type PlanRef,
} from '../contracts/index'
import {
  authorize,
  batches,
  current,
  matchesOriginalSetting,
  type ActionEffect,
  type PlanHost,
} from './execution'
import {
  ensure,
  findRecord,
  retain,
  transaction,
  type JournalStorage,
  type PlanRecord,
} from './journal'
import { content, equal } from './layout'

const manual = (diffId: string): ItemOutcome => ({ diffId, state: 'manual', reason: 'partial' })

// A matching payload alone is insufficient: another window might have produced
// the same result later. Only the exact next CAS revision belongs to this attempt.
async function inspectLayout(row: PlanRecord, ids: string[], undo: boolean) {
  const draft = row.preview
  ensure(draft, 'missing')
  const live = await readLayoutStrict(draft.mode)
  const receipt = row.receipts.find(r => r.layout)?.layout
  const revision = draft.layoutRevision
  if (!undo && equal(live, draft.original) && !receipt) return 'skipped'
  ensure(live, 'missing')
  if (
    live.revision === revision + 1 &&
    equal(content(live), content(createCanonicalLayoutSnapshot(draft.draft))) &&
    (!receipt || equal(live, receipt))
  ) {
    if (!receipt) row.receipts.push({ ids, layout: live })
    return 'applied'
  }
  if (
    receipt &&
    live.revision === revision + 2 &&
    (draft.original
      ? equal(content(live), content(draft.original))
      : equal(content(live), { items: [], slots: [], dockKeys: [] }))
  )
    return 'restored'
  return 'manual'
}

function observed(
  row: PlanRecord,
  d: PlanDiff,
  value: ActionEffect | undefined,
  undo: boolean
): ItemOutcome {
  const id = d.id
  if (!value || value.diffId !== id) return manual(id)
  const { state, compensationRef } = value
  const applied = state === 'applied' || state === 'restart-required'
  if (!applied && state !== 'restored' && state !== 'skipped') return manual(id)
  const receipt = row.receipts.find(r => r.ids.includes(id))
  if (state === 'skipped' && (undo || receipt)) return manual(id)
  if (d.kind === 'setting') {
    if (applied ? !equal(value.actual?.[d.key], d.target) : !matchesOriginalSetting(d, value))
      return manual(id)
  }
  if (applied && d.recovery !== 'none') {
    if (receipt?.ref && compensationRef && receipt.ref !== compensationRef) return manual(id)
    if (!receipt?.ref && !compensationRef) return manual(id)
    if (!receipt && compensationRef) row.receipts.push({ ids: [id], ref: compensationRef })
  }
  return { diffId: id, state }
}

/** Host-only crash recovery, never a model/CLI tool. No apply, compensate, or
 * approval consumption. Failure to prove quiescence leaves the fence untouched. */
export function reconcileInterrupted(
  host: PlanHost,
  storage: JournalStorage,
  ref: PlanRef,
  request: ExecutionRequest,
  limit: number
) {
  const input = structuredClone({ ref, context: request.context, callId: request.callId })
  const trusted = {
    context: input.context,
    callId: input.callId,
    signal: request.signal,
    confirmation: null,
  }
  return transaction<ChangePlan>(
    storage,
    async (journal, save) => {
      const row = findRecord(journal, input.ref)
      const plan = row.plan
      const c = input.context,
        original = plan.context
      ensure(
        c.callerId === original.callerId &&
          c.taskId === original.taskId &&
          c.sessionId === original.sessionId &&
          c.source === original.source,
        'denied'
      )
      ensure(plan.state === 'applying', 'conflict')
      const attempt = row.approved?.[row.approved.length - 1]
      ensure(
        attempt &&
          (attempt.direction === 'submit' || attempt.direction === 'undo') &&
          equal(attempt.ids, plan.selectedDiffIds),
        'invalid'
      )
      ensure(host.interrupted, 'unavailable')
      const checks = await authorize(host, row, trusted, 'inspect', [])
      ensure(
        (await host.interrupted({
          planId: plan.planId,
          revision: plan.revision,
          direction: attempt.direction,
          callId: attempt.callId,
        })) === true,
        'conflict'
      )
      const undo = attempt.direction === 'undo'
      const outcomes = new Map<string, ItemOutcome>()
      for (const group of batches(row)) {
        ensure(!request.signal.aborted, 'cancelled')
        for (const d of group) current(host, checks.get(d.id)!)
        if (row.layoutIds.includes(group[0].id)) {
          let state: ItemOutcome['state'] = 'manual'
          try {
            state = await inspectLayout(
              row,
              group.map(d => d.id),
              undo
            )
          } catch {
            /* missing or unreadable */
          }
          for (const d of group)
            outcomes.set(d.id, state === 'manual' ? manual(d.id) : { diffId: d.id, state })
        } else {
          for (const d of group) {
            ensure(!request.signal.aborted, 'cancelled')
            current(host, checks.get(d.id)!)
            let result = manual(d.id)
            try {
              const evidence = await host.inspect?.(
                structuredClone(d),
                checks.get(d.id)!,
                structuredClone(row)
              )
              result = observed(row, d, evidence, undo)
            } catch {
              /* never publish host errors or infer success from the fence */
            }
            outcomes.set(d.id, d.kind === 'setting' ? { ...result, setting: d.key } : result)
          }
        }
      }
      ensure(!request.signal.aborted, 'cancelled')
      for (const check of checks.values()) {
        const grant = current(host, check)
        if ((check.args as { crossMode: boolean }).crossMode)
          ensure(grant.scope.operations.includes('layout.crossMode'), 'protected')
      }
      plan.outcomes = plan.diffs.map(d => outcomes.get(d.id) ?? { diffId: d.id, state: 'skipped' })
      const selected = [...outcomes.values()]
      const applied = selected.every(o => o.state === 'applied' || o.state === 'restart-required')
      const restored = selected.every(o => o.state === 'restored' || o.state === 'skipped')
      // Rebuild receipt order by execution order even if an older checkpoint was incomplete.
      const order = batches(row)
        .flat()
        .map(d => d.id)
      row.receipts = row.receipts
        .filter(r => r.ids.some(id => outcomes.get(id)?.state !== 'restored'))
        .sort((a, b) => order.indexOf(a.ids[0]) - order.indexOf(b.ids[0]))
      plan.state = applied ? 'applied' : restored ? (undo ? 'undone' : 'failed') : 'partial'
      plan.undoRef = applied && row.receipts.length ? (plan.undoRef ?? crypto.randomUUID()) : null
      row.updatedAt = Date.now()
      retain(journal, row, limit)
      await save()
      return plan.state === 'partial'
        ? { ok: false, reason: 'partial', partial: plan }
        : success(plan)
    },
    true
  )
}
