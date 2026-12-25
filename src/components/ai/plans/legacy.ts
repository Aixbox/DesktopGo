import { getCurrentLanguage } from '../../../lib/i18n/language'
import { checkDraft } from '../draftLayout'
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
import { equal } from './layout'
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
  sessionId?: string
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
    callerId: `desktopgo:${source}`,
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
  return unwrap(
    await transaction<PlanRef>(desktopJournal, async (journal, save) => {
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
  visible?: () => PersistedLayout
) {
  let consumed = false
  let details = ''
  const coordinator = createPlanCoordinator({
    authority: {
      now: Date.now,
      current: ({ context }) => {
        if (source === 'chat' && !undo) visible?.()
        return success({
          callerId: context.callerId,
          scope: context.scope,
          version: 1,
          expiresAt: Number.MAX_SAFE_INTEGER,
        })
      },
      consume: check => {
        if (
          !details ||
          consumed ||
          !check.confirmation ||
          !equal(check.confirmation, plan.confirmations[0])
        )
          return refuse('denied')
        consumed = true
        if (
          source === 'chat' &&
          undo &&
          !window.confirm(`${message('确认撤销这次布局修改？')}\n${details}`)
        )
          return refuse('cancelled')
        if (source === 'cli') {
          const prompt = message(
            undo
              ? 'DesktopGo CLI 请求撤销以下布局，是否允许？'
              : 'DesktopGo CLI 请求应用以下布局，是否允许？'
          )
          if (!window.confirm(`${prompt}\n${details}`)) return refuse('cancelled')
        }
        return success(null)
      },
    },
    async resolve(row, diff, direction) {
      if (
        !row.preview ||
        !equal(row.plan, plan) ||
        diff.kind !== 'action' ||
        diff.capabilityId !== capability.id
      )
        return refuse('denied')
      if (direction === 'submit' && Date.now() - row.updatedAt >= 900_000) return refuse('expired')
      const snapshot = await live()
      if (
        snapshot.scope !== row.preview.mode ||
        (!undo && snapshot.version !== plan.context.baseline)
      )
        return refuse('conflict')
      // Regenerate even for journals written before readable summaries existed.
      const summary = layoutSummary(snapshot, row.preview.original, row.preview.draft)
      if (!summary) return refuse('invalid')
      details = `${message('变更前')}\n${undo ? summary.after : summary.before}\n\n${message('变更后')}\n${undo ? summary.before : summary.after}`
      if (source === 'chat' && !undo && !equal(visible?.(), row.preview.draft))
        return refuse('conflict')
      if (!undo)
        checkDraft(
          row.preview.draft,
          snapshot.icons.map(i => i.key)
        )
      return success({ capability, targetIds: diff.targetIds })
    },
  })
  const result = await coordinator.get(ref)
  if (!result.ok || result.value.state === 'undone') throw new Error('Unknown or expired plan')
  const plan = result.value
  ensure(
    plan.context.source === source &&
      plan.context.callerId === `desktopgo:${source}` &&
      plan.context.taskId === ref.planId,
    'denied'
  )
  const diff = plan.diffs[0]
  ensure(diff.kind === 'action' && plan.diffs.length === 1)
  const response = await coordinator.confirm(
    ref,
    {
      context: plan.context,
      callId: crypto.randomUUID(),
      confirmation: null,
      signal: new AbortController().signal,
    },
    plan.confirmations,
    undo ? 'undo' : 'submit'
  )
  if (!response.ok) {
    if (response.reason === 'cancelled') throw new Error(message('已取消应用。'))
    if (response.reason === 'conflict')
      throw new Error(message('布局或图标已变更，请重新获取图标并预览。'))
    throw new Error(response.reason)
  }
  return response.value
}
