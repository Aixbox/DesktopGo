import {
  refuse,
  success,
  type ChangePlan,
  type ConfirmationScope,
  type ExecutionRequest,
  type ManualEdit,
  type OperationContext,
  type PlanPort,
  type PlanRef,
  type Result,
} from '../contracts/index'
import { applyBatch, authorize, batches, restore, type Direction, type PlanHost } from './execution'
import {
  desktopJournal,
  ensure,
  findRecord,
  guarded,
  PlanError,
  retain,
  transaction,
  type JournalStorage,
} from './journal'
import { equal } from './layout'
import { reconcileInterrupted } from './recovery'
import { prepare, type LayoutPipeline, type Revision } from './planning'

export type { PlanHost, ActionExecutor, ActionEffect } from './execution'
export type { PlanRecord, JournalStorage, Journal } from './journal'
export type { LayoutPipeline, Revision, ActionDiff } from './planning'
export { restoreLayout, applyManualEdit } from './layout'

/** Instantiate in the trusted DesktopGo host. W08/W10 pass a PlanRef, not an
 * executable payload. Bind CLI to its authenticated caller before invoking this port. */
export function createPlanCoordinator(
  host: PlanHost,
  options: { pipeline?: LayoutPipeline; storage?: JournalStorage; limit?: number;requiresBackup?:()=>boolean } = {}
) {
  const storage = options.storage ?? desktopJournal
  const limit = Math.max(1, options.limit ?? 12)
  const get: PlanPort['get'] = ref =>
    guarded(async () => success(findRecord(await storage.read(), ref).plan))
  function preview(ref: PlanRef) {
    return guarded(async () => {
      const row = findRecord(await storage.read(), ref)
      ensure(row.plan.state === 'preview', 'cancelled')
      return success(row.preview ?? null)
    })
  }
  function create(context: OperationContext, revision: Revision) {
    const input = structuredClone({ context, revision })
    return transaction<ChangePlan | null>(storage, async (journal, save) => {
      const row = await prepare(
        { planId: crypto.randomUUID(), revision: 1 },
        input.context,
        input.revision,
        options.pipeline
      )
      if (!row) return success(null)
      if(options.requiresBackup?.())row.backupRequired=true
      retain(journal, row, limit)
      await save()
      return success(row.plan)
    })
  }
  function revise(ref: PlanRef, patch: Revision, manual?: ManualEdit) {
    const input = structuredClone({ ref, patch, manual })
    return transaction<ChangePlan>(storage, async (journal, save) => {
      const old = findRecord(journal, input.ref)
      ensure(['preview', 'cancelled', 'conflict'].includes(old.plan.state), 'conflict')
      if (input.manual) ensure(old.plan.state === 'preview' && old.preview, 'cancelled')
      const next = { planId: old.plan.planId, revision: old.plan.revision + 1 }
      const row = await prepare(
        next,
        input.patch.context ?? old.plan.context,
        input.patch,
        options.pipeline,
        old,
        input.manual
      )
      if (!row) {
        // Do not leave the previously confirmed draft executable after removing everything.
        old.plan.state = 'cancelled'
        await save()
        return success(old.plan)
      }
      if(options.requiresBackup?.())row.backupRequired=true
      if (
        old.backupRequired===row.backupRequired && old.plan.state === 'preview' &&
        equal(old.plan.diffs, row.plan.diffs) &&
        equal(old.plan.context, row.plan.context) &&
        equal(old.plan.selectedDiffIds, row.plan.selectedDiffIds) &&
        equal(old.settingsVersion, row.settingsVersion) &&
        equal(old.atomicGroups, row.atomicGroups) &&
        equal(old.separateConfirmations, row.separateConfirmations) &&
        equal(old.preview?.draft, row.preview?.draft) &&
        equal(old.preview?.measurement, row.preview?.measurement) &&
        equal(old.preview?.original, row.preview?.original)
      )
        return success(old.plan)
      journal.records = journal.records.filter(r => r !== old)
      retain(journal, row, limit)
      await save()
      return success(row.plan)
    })
  }
  function cancel(ref: PlanRef) {
    return transaction<ChangePlan>(storage, async (journal, save) => {
      const row = findRecord(journal, ref)
      ensure(['preview', 'cancelled', 'conflict'].includes(row.plan.state), 'conflict')
      row.plan.state = 'cancelled'
      await save()
      return success(row.plan)
    })
  }
  function confirm(
    ref: PlanRef,
    request: ExecutionRequest,
    scopes: readonly ConfirmationScope[],
    direction: Direction = 'submit'
  ): Promise<Result<ChangePlan>> {
    const input = structuredClone({ ref, scopes, context: request.context, callId: request.callId })
    const trusted = {
      context: input.context,
      callId: input.callId,
      signal: request.signal,
      confirmation: null,
    }
    return transaction<ChangePlan>(storage, async (journal, save) => {
      const row = findRecord(journal, input.ref)
      const { plan } = row
      ensure(direction === 'submit' || direction === 'undo')
      const undo = direction === 'undo'
      ensure(
        plan.context.callerId === trusted.context.callerId &&
          plan.context.source === trusted.context.source,
        'denied'
      )
      if (plan.state === (undo ? 'undone' : 'applied')) return success(plan)
      if (plan.state === 'applying') return { ok: false, reason: 'partial', partial: plan }
      ensure(
        undo ? plan.state === 'applied' && plan.undoRef : plan.state === 'preview',
        plan.state === 'cancelled' ? 'cancelled' : 'conflict'
      )
      let checks
      try {
        checks = await authorize(host, row, trusted, direction, input.scopes)
      } catch (e) {
        if (!undo && e instanceof PlanError && e.reason === 'conflict') {
          plan.state = 'conflict'
          await save()
        }
        throw e
      }
      row.approved = [
        ...(row.approved ?? []),
        { at: Date.now(), ids: [...plan.selectedDiffIds], direction, callId: trusted.callId },
      ]
      plan.state = 'applying'
      // An interrupted fence is not evidence that any selected item was skipped.
      plan.outcomes = plan.diffs.map(d =>
        plan.selectedDiffIds.includes(d.id)
          ? { diffId: d.id, state: 'manual', reason: 'partial' }
          : { diffId: d.id, state: 'skipped' }
      )
      await save() // durable fence before any business write; never retry on timeout
      let failure
      if (!undo) {
        try {
          const remaining = new Set(plan.selectedDiffIds)
          for (const group of batches(row)) {
            for (const d of group) remaining.delete(d.id)
            try {
              await applyBatch(host, row, group, checks)
            } catch (e) {
              plan.outcomes = plan.outcomes.map(o =>
                remaining.has(o.diffId) ? { diffId: o.diffId, state: 'skipped' } : o
              )
              throw e
            }
            await save()
          }
          plan.state = 'applied'
          if (row.receipts.length) plan.undoRef = crypto.randomUUID()
        } catch (e) {
          const restored = await restore(host, row, checks, true)
          plan.state = restored ? 'failed' : 'partial'
          failure = restored
            ? e instanceof PlanError
              ? e.reason
              : ('failed' as const)
            : ('partial' as const)
        }
      } else {
        const restored = await restore(host, row, checks, false)
        plan.state = restored ? 'undone' : 'partial'
        if (restored) plan.undoRef = null
        else failure = 'partial' as const
      }
      row.updatedAt = Date.now()
      retain(journal, row, limit)
      try {
        await save()
      } catch {
        return {
          ok: false,
          reason: 'partial',
          partial: { ...plan, state: 'applying', undoRef: null },
        }
      }
      return failure ? { ok: false, reason: failure, partial: plan } : success(plan)
    })
  }
  const submit: PlanPort['submit'] = (ref, request) =>
    confirm(ref, request, request.confirmation ? [request.confirmation] : [])
  const undo: PlanPort['undo'] = (ref, request) =>
    confirm(ref, request, request.confirmation ? [request.confirmation] : [], 'undo')
  const edit: PlanPort['edit'] = edit => revise(edit, {}, edit)
  function history(sessionId?: string) {
    return guarded(async () =>
      success(
        (await storage.read()).records
          .filter(r => !sessionId || r.plan.context.sessionId === sessionId)
          .map(({ plan, updatedAt, approved }) => ({ plan, updatedAt, approved }))
      )
    )
  }
  function clear(sessionId: string, discardUndo = false) {
    return transaction<number>(storage, async (journal, save) => {
      const removed = journal.records.filter(r => r.plan.context.sessionId === sessionId)
      if (removed.some(r => r.plan.state === 'applying')) return refuse('conflict')
      if (!discardUndo && removed.some(r => r.plan.undoRef)) return refuse('confirmation-required')
      journal.records = journal.records.filter(r => !removed.includes(r))
      await save()
      return success(removed.length)
    })
  }
  return {
    get,
    create,
    revise,
    edit,
    cancel,
    reopen: (ref: PlanRef) => revise(ref, {}),
    preview,
    confirm,
    submit,
    undo,
    history,
    reconcile: (ref: PlanRef, request: ExecutionRequest) =>
      reconcileInterrupted(host, storage, ref, request, limit),
    clear,
  }
}
export type PlanCoordinator = ReturnType<typeof createPlanCoordinator>
