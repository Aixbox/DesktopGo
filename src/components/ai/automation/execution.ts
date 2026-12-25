import { refuse, success, type ChangePlan, type PlanRef } from '../contracts/index'
import { createPlanCoordinator, type ActionDiff, type PlanHost } from '../plans/index'
import { ensure, unwrap } from '../plans/journal'
import { changedLayoutImpacts } from '../preferences/layoutImpacts'
import { equal } from '../plans/layout'
import { checkPreferenceWrite } from '../preferences/index'
import { caller, plan as rebuild, session, snapshot, type Change } from './planner'
import { action, impacts } from './inventory'
import { approved as ownerApproved, type Confirm } from './approval'
import type { Entry, Outcome, Trigger } from './schedule'

const capability = {
  id: action,
  version: 1,
  risk: 'L2',
  description: 'Authorized sidebar changes',
  aliases: [],
  objectTypes: ['sidebar', 'icon'],
  dependencies: ['group.plan', 'group.sort'],
  previewable: true,
  recoverable: true,
  automatic: true,
} as const
const journal = createPlanCoordinator({
  authority: { current: () => refuse('denied'), consume: () => refuse('denied'), now: Date.now },
  resolve: async () => refuse('denied'),
})
const owned = (p: ChangePlan) =>
  p.context.callerId === caller &&
  p.context.source === 'automation' &&
  p.context.sessionId === session &&
  p.diffs.length === 1 &&
  p.diffs[0].kind === 'action' &&
  p.diffs[0].capabilityId === action
export async function status(ref: PlanRef): Promise<Outcome> {
  const result = await journal.get(ref)
  if (!result.ok || !owned(result.value)) return 'manual'
  switch (result.value.state) {
    case 'applied':
    case 'undone':
    case 'conflict':
    case 'cancelled':
    case 'failed':
      return result.value.state
    case 'preview':
      return (await journal.cancel(ref)).ok ? 'cancelled' : 'manual'
    default:
      return 'manual'
  }
}
export const clearPlans = () => journal.clear(session, true)

export async function execute(
  change: Change,
  trigger: Trigger,
  signal: AbortSignal,
  current: () => boolean,
  fence: (ref: PlanRef) => void
): Promise<Outcome> {
  const { context, preview, targetIds, before, after } = change
  const diff: ActionDiff = {
    id: context.taskId,
    kind: 'action',
    capabilityId: action,
    capabilityVersion: 1,
    targetIds,
    before,
    after,
    dependsOn: [],
    risk: 'L2',
    preview: 'live',
    recovery: 'undo',
  }
  const live = () => !signal.aborted && current()
  let policyRevision: number | undefined
  const host: PlanHost = {
    async beforeWrite() {
      ensure(policyRevision !== undefined && live() && Date.now() < trigger.grant.expires, 'denied')
      unwrap(
        await checkPreferenceWrite(policyRevision, [
          ...impacts(targetIds),
          ...changedLayoutImpacts(preview),
        ])
      )
      ensure(live() && Date.now() < trigger.grant.expires, 'denied')
      ensure(
        !globalThis.document?.querySelector?.(
          '[data-icon-dragging="true"], [data-folder-modal="true"]'
        ),
        'conflict'
      )
    },
    authority: {
      now: Date.now,
      consume: () => refuse('denied'),
      current: check =>
        live() && equal(check.context, context) && equal(check.targetIds, targetIds)
          ? success({
              callerId: caller,
              version: context.authorizationVersion,
              scope: context.scope,
              expiresAt: trigger.grant.expires,
              automaticOperations: [action],
            })
          : refuse('denied'),
    },
    async resolve(row, d, direction) {
      if (
        !live() ||
        direction !== 'submit' ||
        !equal(d, diff) ||
        !equal(row.preview?.draft, preview.draft)
      )
        return refuse('denied')
      const fresh = await snapshot(trigger.grant.groups, signal, live)
      if (fresh.baseline !== context.baseline) return refuse('conflict')
      const expected = rebuild(fresh, trigger).change
      if (
        !expected ||
        !equal(expected.preview.draft, preview.draft) ||
        !equal(expected.targetIds, targetIds) ||
        expected.before !== before ||
        expected.after !== after
      )
        return refuse('conflict')
      const policy = await checkPreferenceWrite(fresh.policy.revision, impacts(targetIds))
      if (!policy.ok) return policy
      policyRevision = fresh.policy.revision
      return success({ capability, targetIds })
    },
  }
  const plans = createPlanCoordinator(host, {
    pipeline: {
      measure: async () => preview.measurement,
      build: async () => ({
        mode: 'scroll',
        original: preview.original,
        draft: preview.draft,
        actions: [diff],
      }),
    },
  })
  if (!live()) return 'cancelled'
  const result = await plans.create(context, { changes: [diff], layoutIds: [diff.id] })
  if (!result.ok) return result.reason === 'conflict' ? 'conflict' : 'failed'
  if (!result.value) return 'unchanged'
  const ref = { planId: result.value.planId, revision: result.value.revision }
  fence(ref)
  if (!live()) {
    await plans.cancel(ref)
    return 'cancelled'
  }
  const submitted = await plans.submit(ref, {
    context,
    signal,
    confirmation: null,
    callId: crypto.randomUUID(),
  })
  if (submitted.ok) return submitted.value.state === 'applied' ? 'applied' : 'manual'
  if (submitted.reason === 'partial') return status(ref)
  if (submitted.reason === 'conflict') return 'conflict'
  await plans.cancel(ref)
  return live() ? 'failed' : 'cancelled'
}

/** Undo is a new, one-shot human approval, not a revival of the old grant. */
export async function undo(
  entry: Entry,
  signal: AbortSignal,
  confirm: Confirm,
  current: () => boolean = () => true
): Promise<Outcome> {
  const ref = entry.ref
  if (!ref) return 'failed'
  const read = await journal.get(ref)
  if (!read.ok || !owned(read.value) || read.value.state !== 'applied') return 'conflict'
  const plan = read.value,
    context = plan.context,
    diff = plan.diffs[0]
  if (diff.kind !== 'action') return 'failed'
  const ids = diff.targetIds
  const groupIds = [
    ...new Set([
      ...entry.moves.filter(m => !m.suggested).flatMap(m => [m.from, m.to]),
      ...entry.sorted,
    ]),
  ]
  const expiresAt = Date.now() + 60_000
  const live = () => !signal.aborted && Date.now() < expiresAt && current()
  const fresh = await snapshot(groupIds, signal, live)
  if (!ids.every(id => groupIds.includes(id) || fresh.apps.has(id))) return 'protected'
  const label = (id: string) =>
    fresh.apps.get(id) ?? fresh.catalog.categories.find(g => g.id === id)?.name ?? id
  const describe = (text: string) =>
    (JSON.parse(text) as [string, [string, number][]][])
      .map(
        ([id, items]) =>
          `${label(id)}: ${items.map(([key, i]) => `${i + 1}. ${label(key)}`).join(', ')}`
      )
      .join('\n')
  if (
    !(await ownerApproved(signal, live, () =>
      confirm(`${describe(diff.after)}\n↓\n${describe(diff.before)}`)
    ))
  )
    return 'cancelled'
  let approved = true
  const affected: import('../preferences/index').PreferenceImpact[] = impacts(ids)
  const plans = createPlanCoordinator({
    async beforeWrite() {
      ensure(live(), 'denied')
      unwrap(await checkPreferenceWrite(fresh.policy.revision, affected))
      ensure(live(), 'denied')
    },
    authority: {
      now: Date.now,
      current: check =>
        live() && equal(check.context, context) && equal(check.targetIds, ids)
          ? success({
              callerId: caller,
              scope: context.scope,
              version: context.authorizationVersion,
              expiresAt,
            })
          : refuse('denied'),
      consume(check) {
        if (!approved || !equal(check.confirmation, plan.confirmations[0])) return refuse('denied')
        approved = false
        return success(null)
      },
    },
    async resolve(row, d, direction) {
      if (
        direction !== 'undo' ||
        !equal(row.plan, plan) ||
        !equal(d, diff) ||
        (await snapshot(groupIds, signal, live)).baseline !== fresh.baseline
      )
        return refuse('conflict')
      if (!row.preview) return refuse('missing')
      affected.push(...changedLayoutImpacts(row.preview))
      const policy = await checkPreferenceWrite(fresh.policy.revision, affected)
      return policy.ok ? success({ capability, targetIds: ids }) : policy
    },
  })
  const result = await plans.undo(ref, {
    context,
    signal,
    callId: crypto.randomUUID(),
    confirmation: plan.confirmations[0],
  })
  return result.ok ? 'undone' : result.reason === 'partial' ? 'manual' : 'conflict'
}
