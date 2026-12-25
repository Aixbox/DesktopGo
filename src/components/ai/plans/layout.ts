import {
  createCanonicalLayoutSnapshot,
  materializeLayoutFromCanonicalPlacements,
} from '../../icon-grid/domain/canonicalLayout'
import { validatePersistedLayout } from '../../icon-grid/domain/layoutValidation'
import { readLayoutStrict, writePersistedLayout } from '../../icon-grid/services/layoutStore'
import type { LayoutDraft, ManualEdit, PersistedLayout } from '../contracts'
import { ensure, PlanError } from './journal'

function canonical(value: unknown) {
  return JSON.stringify(value, (_, v) =>
    object(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map(k => [k, v[k]])
        )
      : v
  )
}
export const equal = (a: unknown, b: unknown) => canonical(a) === canonical(b)
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

// Three-way inverse: never substitute a whole pre-commit snapshot for live data.
// IDs rather than display names distinguish duplicate group and folder names.
function inverse(before: unknown, after: unknown, live: unknown, field = ''): unknown {
  if (equal(before, after)) return live
  if (equal(after, live)) return before
  if (object(before) && object(after) && object(live)) {
    const result = { ...live }
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const value = inverse(before[key], after[key], live[key], key)
      if (value === undefined) delete result[key]
      else result[key] = value
    }
    return result
  }
  ensure(Array.isArray(before) && Array.isArray(after) && Array.isArray(live), 'conflict')
  if (field === 'scrollGroups' || field === 'items') {
    const id = (item: Record<string, string>) =>
      item.type === 'icon' ? item.key : `${item.type ?? 'group'}:${item.id}`
    const index = (items: Record<string, string>[]) =>
      Object.fromEntries(items.map(item => [id(item), item]))
    const previous = before.map(id),
      written = after.map(id),
      current = live.map(id)
    const order = equal(previous, written) ? current : previous
    ensure(equal(previous, written) || equal(written, current), 'conflict')
    const values = inverse(index(before), index(after), index(live)) as Record<string, unknown>
    return order.map(key => values[key])
  }
  ensure(before.length === after.length && live.length === after.length, 'conflict')
  return live.map((value, i) => inverse(before[i], after[i], value))
}
export function content(layout: PersistedLayout) {
  const { checksum, revision, placements, coordinates, ...rest } = layout
  return { ...rest, slots: rest.slots ?? [] }
}
export function restoreLayout(
  before: PersistedLayout | null,
  after: PersistedLayout,
  live: PersistedLayout
) {
  if (!before) {
    ensure(equal(content(after), content(live)), 'conflict')
    return null
  }
  const restored = inverse(content(before), content(after), content(live)) as PersistedLayout
  ensure(validatePersistedLayout(restored).valid, 'conflict')
  return restored
}

export function applyManualEdit(preview: LayoutDraft, edit: ManualEdit) {
  ensure(
    edit.planId === preview.planId &&
      edit.revision === preview.revision &&
      edit.layoutRevision === preview.layoutRevision &&
      edit.geometryKey === preview.measurement.geometryKey,
    'conflict'
  )
  const layout = createCanonicalLayoutSnapshot(preview.draft)
  const placements = new Map(layout.placements?.map(p => [p.id, p]))
  for (const placement of edit.placements) {
    ensure(placements.has(placement.id), 'missing')
    placements.set(placement.id, placement)
  }
  const next = edit.placements.length
    ? materializeLayoutFromCanonicalPlacements({ ...layout, placements: [...placements.values()] })
    : { ...preview.draft }
  if (edit.groups) {
    ensure(preview.mode === 'scroll')
    next.scrollGroups = edit.groups
    next.scrollGroupItemsExplicit = true
  }
  ensure(validatePersistedLayout(next).valid)
  return { ...preview, draft: next, edits: [...preview.edits, edit] }
}

export async function checkLayout(preview: LayoutDraft) {
  const live = await readLayoutStrict(preview.mode)
  ensure(
    (live?.revision ?? 0) === preview.layoutRevision && equal(live, preview.original),
    'conflict'
  )
  ensure(validatePersistedLayout(preview.draft).valid)
}
export async function commitLayout(preview: LayoutDraft, beforeWrite?: () => Promise<void>) {
  await checkLayout(preview)
  const acknowledged = await writePersistedLayout(
    preview.draft,
    preview.mode,
    preview.layoutRevision,
    true,
    beforeWrite
  ).then(
    () => true,
    error => {
      if (error instanceof PlanError) throw error
      return false
    }
  )
  const live = await readLayoutStrict(preview.mode)
  // A lost IPC result is not grounds to issue a second write. Only claim a
  // matching new revision; unrelated concurrent writes are never ours to undo.
  if (!acknowledged && equal(live, preview.original)) throw new PlanError('failed')
  ensure(
    live &&
      (live.revision ?? 0) <= preview.layoutRevision + 1 &&
      equal(content(live), content(createCanonicalLayoutSnapshot(preview.draft))),
    'partial'
  )
  return live
}
export async function checkUndoLayout(preview: LayoutDraft, after: PersistedLayout) {
  const live = await readLayoutStrict(preview.mode)
  ensure(live, 'conflict')
  return { live, restored: restoreLayout(preview.original, after, live) }
}
export async function undoLayout(
  preview: LayoutDraft,
  after: PersistedLayout,
  beforeWrite?: () => Promise<void>
) {
  const { live, restored } = await checkUndoLayout(preview, after)
  await writePersistedLayout(restored, preview.mode, live.revision ?? 0, false, beforeWrite)
  const actual = await readLayoutStrict(preview.mode)
  ensure(
    actual && (restored ? equal(content(actual), content(restored)) : !actual.items.length),
    'partial'
  )
}
