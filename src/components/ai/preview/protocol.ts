import type {
  GridMeasurement,
  LayoutDraft,
  ManualEdit,
  PlanRef,
  PublicSettings,
  SettingsDraft,
  Result,
} from '../contracts'
import type { PersistedLayout } from '../../icon-grid/model'
import { createCanonicalLayoutSnapshot } from '../../icon-grid/domain/canonicalLayout'
import { unprojectGroupEdit } from '../groups/dockProjection'

export const channel = 'desktopgo:plan-preview-v1'
export type GridTarget = Pick<
  PublicSettings,
  | 'launchpadGridViewMode'
  | 'iconSize'
  | 'titleLineCount'
  | 'windowMode'
  | 'dockEnabled'
  | 'drawerModeEnabled'
  | 'showHiddenIconsEntry'
>
export type Frame = { epoch: string; seq: number; ref: PlanRef }
export type Content = { settings: SettingsDraft; grid: GridTarget; image?: string }
export type Request = Frame &
  (
    | { action: 'clear' }
    | (Content &
        (
          | { action: 'measure' }
          | { action: 'show'; measurement: GridMeasurement; preview: LayoutDraft | null }
        ))
  )
export type Notice = Frame &
  (
    | { action: 'measured' | 'resize'; measurement: GridMeasurement }
    | { action: 'edit'; edit: ManualEdit }
    | { action: 'dismiss' | 'apply' | 'ready' | 'conflict' }
  )
export const matches = (a: PlanRef, b: PlanRef) =>
  a.planId === b.planId && a.revision === b.revision
export const sameGrid = (a: GridMeasurement, b: GridMeasurement) =>
  a.geometryKey === b.geometryKey &&
  a.width === b.width &&
  a.height === b.height &&
  a.columns === b.columns &&
  a.rows === b.rows

/** The webview epoch is rotated on chat close. Fence asynchronous reads as
 * well as transport delivery; a cancelled probe cannot hydrate the next grid. */
export class PreviewFence {
  epoch = crypto.randomUUID()
  private seq = 0
  private revisions = new Map<string, number>()
  take(frame: Frame & { action?: Request['action'] }) {
    const { planId, revision } = frame.ref
    if (
      frame.epoch !== this.epoch ||
      !Number.isSafeInteger(frame.seq) ||
      frame.seq <= this.seq ||
      revision < (this.revisions.get(planId) ?? 0)
    )
      return false
    this.seq = frame.seq
    // A measurement may be for a speculative revision W02 later collapses.
    if (frame.action !== 'measure') this.revisions.set(planId, revision)
    return true
  }
  current(frame: Frame) {
    return frame.epoch === this.epoch && frame.seq === this.seq
  }
  close() {
    this.epoch = crypto.randomUUID()
    this.seq = 0
    this.revisions.clear()
  }
}

export function manualDelta(
  preview: LayoutDraft,
  layout: PersistedLayout,
  dockEnabled: boolean
): Result<ManualEdit | null> {
  if (layout.geometryKey !== preview.measurement.geometryKey)
    return { ok: false, reason: 'conflict' }
  const next = createCanonicalLayoutSnapshot(layout)
  const previous = createCanonicalLayoutSnapshot(preview.draft)
  const parent = new Map(previous.placements?.map(p => [p.id, p.container]))
  // A new folder needs a separately planned action. ManualEdit cannot encode
  // its metadata, so never silently discard an unsupported structural change.
  if (
    next.placements?.some(p => !parent.has(p.id)) ||
    next.placements?.length !== previous.placements?.length
  )
    return { ok: false, reason: 'conflict' }
  const edit = unprojectGroupEdit(
    preview,
    {
      planId: preview.planId,
      revision: preview.revision,
      layoutRevision: preview.layoutRevision,
      geometryKey: preview.measurement.geometryKey,
      // Sidebar membership/order is authoritative; compacted backing slots are not user edits.
      groups: preview.mode === 'scroll' ? next.scrollGroups : undefined,
      placements: (next.placements ?? []).filter(
        p =>
          preview.mode !== 'scroll' ||
          typeof p.container === 'object' ||
          typeof parent.get(p.id) === 'object' ||
          p.container === 'dock'
      ),
    },
    dockEnabled
  )
  if (!edit.ok) return edit
  if (
    !edit.value.placements.length &&
    (!edit.value.groups ||
      JSON.stringify(edit.value.groups) === JSON.stringify(preview.draft.scrollGroups))
  )
    return { ok: true, value: null }
  return edit
}
