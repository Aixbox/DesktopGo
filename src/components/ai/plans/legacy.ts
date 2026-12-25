import { getCurrentLanguage } from '../../../lib/i18n/language'
import { checkDraft } from '../draftLayout'
import { checkPreferenceWrite, readPreferencePolicy } from '../preferences/index'
import { changedLayoutImpacts } from '../preferences/layoutImpacts'

export interface CliLease { callerId: string; check: () => void }
import {
  refuse,
  success,
  type OperationContext,
  type PersistedLayout,
  type PlanRef,
  type ChangePlan,
} from '../contracts/index'
import { createPlanCoordinator } from './index'
import { desktopJournal, ensure, retain, transaction, unwrap, type PlanRecord } from './journal'
import { checkLayout, checkUndoLayout, equal } from './layout'
import { confirmed, confirmationLifetime } from './confirmation'
import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import { layoutSummary, summaryMessages } from './summary'
import type { OrganizeSnapshot } from '../organizePlan'

export const planMessages = {
  ...summaryMessages,
  变更前: 'Before',
  变更后: 'After',
  'DesktopGo CLI 请求应用以下布局，是否允许？': 'Allow DesktopGo CLI to apply this layout?',
  'DesktopGo CLI 请求撤销以下布局，是否允许？': 'Allow DesktopGo CLI to undo this layout?',
  '允许向两种模式共享的图标库添加以下网站？撤销布局不会删除网站。':
    'Add these websites to the icon library shared by both modes? Undoing the layout will not delete them.',
  '布局或图标已变更，请重新获取图标并预览。':
    'The layout or icons changed. Reload and preview again.',
  '已取消应用。': 'Application cancelled.',
  '确认撤销这次布局修改？': 'Undo this layout change?',
} as const
export const message = (key: keyof typeof planMessages) =>
  getCurrentLanguage() === 'en' ? planMessages[key] : key
const capability = {
  id: 'layout.apply',
  version: 1,
  risk: 'L2',
  description: 'Layout',
  aliases: [],
  objectTypes: ['layout'],
  dependencies: [],
  previewable: true,
  recoverable: true,
} as const

// Legacy previews already contain materialized slots. Geometry not recorded by v1-v9
// is marked unknown (zero); never use that sentinel for a new settings/layout calculation.
export async function adoptLayout(
  snapshot: OrganizeSnapshot,
  original: PersistedLayout | null,
  draft: PersistedLayout,
  source: 'cli' | 'chat',
  sessionId?: string,
  lease?: CliLease
) {
  const icons = snapshot.icons.map(i => i.key)
  checkDraft(draft, icons)
  const widgets = (layout: PersistedLayout | null) =>
    layout?.items.filter(i => i.type === 'widget') ?? []
  ensure(equal(widgets(original), widgets(draft)), 'protected')
  const summary = layoutSummary(snapshot, original, draft)
  if (!summary) return null
  const ref = { planId: crypto.randomUUID(), revision: 1 }
  const id = capability.id
  const targetIds = [
    ...new Set([
      snapshot.scope,
      ...icons,
      ...[original, draft].flatMap(
        layout => layout?.items.flatMap(i => (i.type === 'folder' ? [`folder:${i.id}`] : [])) ?? []
      ),
      ...(original?.scrollGroups ?? []).map(g => g.id),
      ...(draft.scrollGroups ?? []).map(g => g.id),
    ]),
  ]
  const context: OperationContext = {
    taskId: ref.planId,
    sessionId: sessionId ?? ref.planId,
    callerId: lease?.callerId ?? `desktopgo:${source}`,
    source,
    layoutMode: snapshot.scope,
    containerId: null,
    selectedIds: icons,
    locked: true,
    mode: 'collaborate',
    baseline: snapshot.version,
    authorizationVersion: 1,
    scope: { allowedIds: targetIds, operations: [id], protectedIds: [] },
  }
  const plan: ChangePlan = {
    ...ref,
    version: 1,
    context,
    state: 'preview',
    outcomes: [],
    undoRef: null,
    selectedDiffIds: [id],
    confirmations: [{ ...ref, diffIds: [id], targetIds, risk: 'L2' }],
    diffs: [
      {
        kind: 'action',
        capabilityId: id,
        capabilityVersion: 1,
        id,
        ...summary,
        targetIds,
        risk: 'L2',
        preview: 'live',
        recovery: 'undo',
        dependsOn: [],
      },
    ],
  }
  const row: PlanRecord = {
    plan,
    layoutIds: [id],
    updatedAt: Date.now(),
    receipts: [],
    preview: {
      ...ref,
      mode: snapshot.scope,
      layoutRevision: original?.revision ?? 0,
      original,
      draft,
      edits: [],
      settings: { version: 1, baseline: snapshot.version, revision: 1, target: {}, diffs: [] },
      measurement: {
        geometryKey: draft.geometryKey ?? '',
        columns: draft.columns ?? 0,
        rows: draft.columns && draft.pageSize ? Math.ceil(draft.pageSize / draft.columns) : 0,
        width: 0,
        height: 0,
      },
    },
  }
  if (source === 'cli') {
    row.cliPolicyRevision = (await readPreferencePolicy()).revision
    ensure(Number.isSafeInteger(row.cliPolicyRevision), 'unavailable')
  }
  return unwrap(
    await transaction<PlanRef>(desktopJournal, async (journal, save) => {
      if (source === 'cli') {
        unwrap(await checkPreferenceWrite(row.cliPolicyRevision!, changedLayoutImpacts(row.preview!)))
        lease?.check()
      }
      retain(journal, structuredClone(row), 32)
      await save()
      return success(ref)
    })
  )
}

/** The legacy pipe transports only a plan ID. It cannot supply permission, a
 * replacement draft, a revision or an execution context. Chat's local commit
 * is already a button action; validate its exact still-visible preview again. */
export async function executeLayout(
  ref: PlanRef,
  source: 'cli' | 'chat',
  undo: boolean,
  live: () => Promise<OrganizeSnapshot>,
  visible?: () => PersistedLayout,
  lease?: CliLease
) {
  const identity = { planId: ref.planId, revision: ref.revision }
  const deadline = Date.now() + confirmationLifetime
  // Snapshot before asking. No journal lock, transaction or business write may
  // span the user interaction. Compare the whole row again inside resolve.
  const original = structuredClone(
    (await desktopJournal.read()).records.find(r => r.plan.planId === identity.planId)
  )
  if (!original || original.plan.state === 'undone') throw new Error('Unknown or expired plan')
  const { plan, preview } = original
  ensure(
    preview &&
      plan.version === 1 &&
      plan.revision === identity.revision &&
      preview.planId === identity.planId &&
      preview.revision === identity.revision,
    'conflict'
  )
  ensure(
    plan.context.source === source &&
      plan.context.callerId === (lease?.callerId ?? `desktopgo:${source}`) &&
      plan.context.taskId === identity.planId,
    'denied'
  )
  const diff = plan.diffs[0]
  ensure(
    plan.diffs.length === 1 &&
      diff.kind === 'action' &&
      diff.capabilityId === capability.id &&
      plan.confirmations.length === 1 &&
      equal(plan.confirmations[0], {
        ...identity,
        diffIds: [diff.id],
        targetIds: diff.targetIds,
        risk: capability.risk,
      }),
    'denied'
  )
  if (!undo && plan.state === 'applied') return plan
  ensure(undo ? plan.state === 'applied' && plan.undoRef : plan.state === 'preview', 'conflict')
  const expiresAt = undo ? deadline : Math.min(deadline, original.updatedAt + 900_000)
  ensure(Date.now() < expiresAt, 'expired')
  const snapshot = structuredClone(await live())
  const changed = () => new Error(message('布局或图标已变更，请重新获取图标并预览。'))
  if (snapshot.scope !== preview.mode || (!undo && snapshot.version !== plan.context.baseline))
    throw changed()
  const after = original.receipts.find(r => r.layout)?.layout
  if (undo) {
    ensure(after, 'missing')
    await checkUndoLayout(preview, after)
  } else {
    await checkLayout(preview)
    checkDraft(
      preview.draft,
      snapshot.icons.map(i => i.key)
    )
    if (source === 'chat' && !equal(visible?.(), preview.draft)) throw changed()
  }
  const layout = await readLayoutStrict(preview.mode)
  const check = async () => {
    if (source !== 'cli') return
    ensure(!original.backupRequired && Number.isSafeInteger(original.cliPolicyRevision), 'denied')
    const inverse = undo && after ? await checkUndoLayout(preview, after) : null
    const pair = inverse?.restored
      ? { mode: preview.mode, original: inverse.live, draft: inverse.restored }
      : preview
    unwrap(await checkPreferenceWrite(original.cliPolicyRevision!, changedLayoutImpacts(pair)))
    lease?.check()
    ensure(Date.now() < expiresAt, 'expired')
  }
  await check()
  const summary = layoutSummary(snapshot, preview.original, preview.draft)
  ensure(summary, 'invalid')
  const details = `${message('变更前')}\n${undo ? summary.after : summary.before}\n\n${message('变更后')}\n${undo ? summary.before : summary.after}`
  const prompt =
    source === 'cli'
      ? message(
          undo
            ? 'DesktopGo CLI 请求撤销以下布局，是否允许？'
            : 'DesktopGo CLI 请求应用以下布局，是否允许？'
        )
      : message('确认撤销这次布局修改？')
  const callId = crypto.randomUUID()
  const approval =
    (source === 'chat' && !undo) || (await confirmed(`${prompt}\n${details}`, expiresAt))
  if (!approval) throw new Error(message('已取消应用。'))
  await check()
  const direction = undo ? 'undo' : 'submit'
  const unchanged = async () =>
    equal(await live(), snapshot) &&
    equal(await readLayoutStrict(preview.mode), layout) &&
    (source !== 'chat' || undo || equal(visible?.(), preview.draft))
  if (!(await unchanged())) throw changed()
  ensure(Date.now() < expiresAt, 'expired')
  let consumed = false
  let revalidated = false
  const coordinator = createPlanCoordinator({
    beforeWrite: check,
    authority: {
      now: Date.now,
      current: ({ context }) => {
        if (source === 'chat' && !undo) visible?.()
        return success({
          callerId: context.callerId,
          scope: context.scope,
          version: 1,
          expiresAt,
        })
      },
      consume: check => {
        if (
          !approval ||
          !revalidated ||
          consumed ||
          Date.now() >= expiresAt ||
          check.callId !== callId ||
          !equal(check.context, plan.context) ||
          !equal(check.args, { direction, ...identity, diff, crossMode: false }) ||
          !equal(check.confirmation, plan.confirmations[0])
        )
          return refuse('denied')
        consumed = true
        return success(null)
      },
    },
    async resolve(row, candidate, operation, request) {
      if (
        operation !== direction ||
        request.callId !== callId ||
        !equal(row, original) ||
        !equal(candidate, diff) ||
        !equal(request.context, plan.context)
      )
        return refuse('denied')
      if (!(await unchanged())) return refuse('cancelled')
      await check()
      revalidated = true
      return success({ capability, targetIds: diff.targetIds })
    },
  })
  const response = await coordinator.confirm(
    identity,
    {
      context: plan.context,
      callId,
      confirmation: null,
      signal: new AbortController().signal,
    },
    plan.confirmations,
    direction
  )
  if (!response.ok) {
    if (response.reason === 'cancelled') throw new Error(message('已取消应用。'))
    if (response.reason === 'conflict')
      throw new Error(message('布局或图标已变更，请重新获取图标并预览。'))
    throw new Error(response.reason)
  }
  return response.value
}
