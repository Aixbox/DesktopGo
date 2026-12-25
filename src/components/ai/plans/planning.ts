import {
  checkScope,
  type ChangePlan,
  type GridMeasurement,
  type LayoutDraft,
  type ManualEdit,
  type OperationContext,
  type PlanDiff,
  type PlanRef,
  type SettingDiff,
  type SettingsDraft,
} from '../contracts/index'
import { ensure, unwrap, type PlanRecord } from './journal'
import { applyManualEdit, equal } from './layout'

export type ActionDiff = Extract<PlanDiff, { kind: 'action' }>
export const targets = (d: PlanDiff) => (d.kind === 'setting' ? [d.key] : [...d.targetIds])
export const operation = (d: PlanDiff) => (d.kind === 'setting' ? 'settings.apply' : d.capabilityId)
export interface LayoutPipeline {
  /** W10 measures the temporary settings; no persisted setting is changed here. */
  measure(settings: SettingsDraft, ref: PlanRef): Promise<GridMeasurement>
  /** W03 recomputes only selected operations against the target mode's own layout.
   * previous contains all manual edits, including the newest drag. Return the exact
   * new layout operations (not resource/scene actions) for the resulting draft. */
  build(input: {
    ref: PlanRef
    context: OperationContext
    settings: SettingsDraft
    measurement: GridMeasurement
    selected: ActionDiff[]
    previous?: LayoutDraft
  }): Promise<{
    mode: LayoutDraft['mode']
    original: LayoutDraft['original']
    draft: LayoutDraft['draft']
    actions: ActionDiff[]
  }>
}
export interface Revision {
  /** Upsert by diff ID. Do not regenerate unaffected resources. */
  changes?: readonly PlanDiff[]
  /** W04 snapshot identity is independent of the plan's edit counter. */
  settingsVersion?: Pick<SettingsDraft, 'baseline' | 'revision'>
  atomicGroups?: readonly (readonly string[])[]
  separateConfirmations?: readonly string[]
  remove?: readonly string[]
  deselect?: readonly string[]
  select?: readonly string[]
  layoutIds?: readonly string[]
  /** Host-provided rebase, never from a model. */
  context?: OperationContext
  remeasure?: boolean
}

function ordered(diffs: readonly PlanDiff[]) {
  const byId = new Map(diffs.map(d => [d.id, d]))
  ensure(byId.size === diffs.length)
  const result: PlanDiff[] = []
  const seen = new Set<string>(),
    visiting = new Set<string>()
  function visit(id: string) {
    if (seen.has(id)) return
    const d = byId.get(id)
    ensure(d && !visiting.has(id))
    visiting.add(id)
    d.dependsOn.forEach(visit)
    visiting.delete(id)
    seen.add(id)
    result.push(d)
  }
  byId.forEach(d => visit(d.id))
  return result
}

function validatePublic(diff: PlanDiff, context: OperationContext) {
  ensure(diff.id && ['L2', 'L3', 'L4'].includes(diff.risk) && targets(diff).length)
  unwrap(checkScope(context.scope, operation(diff), targets(diff)))
  // Only typed public summaries and opaque IDs may enter the local journal. Raw
  // arguments and credentials belong to the host, not to PlanDiff extensions.
  ensure(
    !/(?:[a-z]:\\\\|https?:\/\/|bearer\s|sk-[\w-]{12,}|"(?:apiKey|password|secret|token|authorization|args|path)"\s*:)/i.test(
      JSON.stringify(diff)
    ),
    'protected'
  )
  if (
    diff.kind === 'setting' &&
    ['createFileTargetDir', 'importedFilesDirectory', 'launchpadBackgroundImage'].includes(diff.key)
  ) {
    for (const value of [diff.saved, diff.target, diff.effective]) {
      if (value === null) continue
      ensure(
        typeof value === 'object' &&
          Object.keys(value).length === 1 &&
          (diff.key === 'launchpadBackgroundImage' ? 'resourceId' in value : 'configured' in value),
        'protected'
      )
    }
  }
}
export async function prepare(
  ref: PlanRef,
  context: OperationContext,
  patch: Revision,
  pipeline?: LayoutPipeline,
  old?: PlanRecord,
  edit?: ManualEdit
): Promise<PlanRecord | null> {
  const previous = old?.plan
  ensure(context.baseline && context.callerId && context.mode !== 'suggest', 'denied')
  if (previous)
    ensure(
      previous.context.callerId === context.callerId &&
        previous.context.taskId === context.taskId &&
        previous.context.sessionId === context.sessionId &&
        previous.context.source === context.source,
      'denied'
    )
  const version = patch.settingsVersion ??
    (old?.settingsVersion &&
    (old.settingsVersion.baseline === context.baseline ||
      previous?.diffs.some(d => d.kind === 'setting'))
      ? old.settingsVersion
      : undefined) ?? {
      baseline: context.baseline,
      revision: old?.preview?.settings.revision ?? 1,
    }
  ensure(
    version.baseline === context.baseline &&
      Number.isSafeInteger(version.revision) &&
      version.revision > 0,
    'conflict'
  )
  // Never copy a full SettingsDraft into the snapshot identity.
  const settingsVersion = { baseline: version.baseline, revision: version.revision }
  const entries = new Map(previous?.diffs.map(d => [d.id, d]))
  const selected = new Set(previous?.selectedDiffIds)
  const layoutIds = new Set(patch.layoutIds ?? old?.layoutIds)
  const changed = new Set<string>()
  for (const diff of patch.changes ?? []) {
    ensure(!changed.has(diff.id))
    validatePublic(diff, context)
    changed.add(diff.id)
    if (!entries.has(diff.id)) selected.add(diff.id)
    entries.set(diff.id, diff)
  }
  if (old?.settingsVersion && !equal(settingsVersion, old.settingsVersion)) {
    // Rebasing needs freshly resolved saved/effective values for every retained setting.
    for (const d of entries.values())
      if (d.kind === 'setting')
        ensure(changed.has(d.id) || patch.remove?.includes(d.id), 'conflict')
  }
  for (const group of old?.atomicGroups ?? []) {
    if (group.some(id => changed.has(id)))
      ensure(
        group.every(id => changed.has(id)),
        'conflict'
      )
  }
  for (const id of patch.select ?? []) {
    ensure(entries.has(id))
    selected.add(id)
  }
  for (const id of patch.deselect ?? []) {
    ensure(entries.has(id))
    selected.delete(id)
  }
  const removed = new Set(patch.remove)
  for (const d of ordered([...entries.values()])) {
    if (
      d.dependsOn.some(id => removed.has(id)) ||
      (d.kind === 'setting' && equal(d.saved, d.target) && equal(d.effective, d.target))
    )
      removed.add(d.id)
    if (removed.has(d.id)) {
      entries.delete(d.id)
      layoutIds.delete(d.id)
      selected.delete(d.id)
    }
    if (d.dependsOn.some(id => !selected.has(id))) selected.delete(d.id)
  }
  // Reject rather than silently changing the user's selection. Dropping a group
  // definition cannot disarm a previously recorded constraint.
  const atomicGroups = [...(old?.atomicGroups ?? [])].filter(g => !g.every(id => removed.has(id)))
  for (const group of patch.atomicGroups ?? []) {
    if (!atomicGroups.some(g => equal([...g].sort(), [...group].sort()))) atomicGroups.push(group)
  }
  const grouped = new Set<string>()
  for (const group of atomicGroups) {
    ensure(group.length > 1)
    for (const id of group) {
      ensure(
        !grouped.has(id) &&
          entries.get(id)?.kind === 'setting' &&
          selected.has(id) === selected.has(group[0]),
        'conflict'
      )
      grouped.add(id)
    }
  }
  const separateConfirmations = [
    ...new Set([...(old?.separateConfirmations ?? []), ...(patch.separateConfirmations ?? [])]),
  ].filter(id => !removed.has(id))
  for (const id of separateConfirmations) ensure(entries.get(id)?.kind === 'setting')
  for (const id of layoutIds) ensure(entries.get(id)?.kind === 'action')
  const settings = [...entries.values()].filter(
    (d): d is SettingDiff => selected.has(d.id) && d.kind === 'setting'
  )
  ensure(new Set(settings.map(d => d.key)).size === settings.length)
  let preview: LayoutDraft | undefined
  const actions = [...entries.values()].filter(
    (d): d is ActionDiff => d.kind === 'action' && selected.has(d.id) && layoutIds.has(d.id)
  )
  if (actions.length || edit || (patch.remeasure && old?.preview)) {
    ensure(pipeline, 'unavailable')
    const previousDraft =
      edit && old?.preview ? applyManualEdit(old.preview, edit) : (old?.preview ?? old?.suspended)
    const draft: SettingsDraft = {
      version: 1,
      baseline: context.baseline,
      revision: settingsVersion.revision,
      target: Object.fromEntries(settings.map(d => [d.key, d.target])),
      diffs: settings,
    }
    const measurement = await pipeline.measure(structuredClone(draft), { ...ref })
    ensure(
      measurement.geometryKey &&
        [measurement.rows, measurement.columns, measurement.width, measurement.height].every(
          n => Number.isFinite(n) && n > 0
        )
    )
    const built = await pipeline.build(
      structuredClone({
        ref,
        context,
        settings: draft,
        measurement,
        selected: actions,
        previous: previousDraft,
      })
    )
    ensure(built.mode === (draft.target.launchpadGridViewMode ?? context.layoutMode), 'conflict')
    for (const d of actions) {
      entries.delete(d.id)
      layoutIds.delete(d.id)
      selected.delete(d.id)
    }
    for (const d of built.actions) {
      ensure(d.kind === 'action' && d.recovery !== 'none')
      ensure(!entries.has(d.id))
      entries.set(d.id, d)
      layoutIds.add(d.id)
      selected.add(d.id)
    }
    if (built.actions.length)
      preview = {
        ...ref,
        settings: draft,
        measurement,
        mode: built.mode,
        original: built.original,
        draft: built.draft,
        layoutRevision: built.original?.revision ?? 0,
        edits: previousDraft?.edits ?? [],
      }
  }
  const diffs = ordered([...entries.values()])
  if (!diffs.length) return null
  for (const diff of diffs) {
    validatePublic(diff, context)
    if (selected.has(diff.id)) ensure(diff.dependsOn.every(id => selected.has(id)))
  }
  const active = diffs.filter(d => selected.has(d.id))
  const plan: ChangePlan = {
    ...ref,
    context,
    version: 1,
    diffs,
    selectedDiffIds: active.map(d => d.id),
    confirmations: active.map(d => ({
      ...ref,
      diffIds: [d.id],
      targetIds: targets(d),
      risk: d.risk,
    })),
    state: 'preview',
    outcomes: [],
    undoRef: null,
  }
  const suspended = !preview && layoutIds.size ? (old?.preview ?? old?.suspended) : undefined
  return {
    plan,
    ...(old?.backupRequired || context.baseline.split(':')[1] === 'zip'
      ? { backupRequired: true as const }
      : {}),
    settingsVersion,
    atomicGroups,
    separateConfirmations,
    preview,
    suspended,
    layoutIds: [...layoutIds],
    updatedAt: Date.now(),
    receipts: [],
  }
}
