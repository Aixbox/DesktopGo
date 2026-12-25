import {
  createCanonicalLayoutSnapshot,
  materializeLayoutFromCanonicalPlacements,
} from '../../icon-grid/domain/canonicalLayout'
import { prepareMeasuredPagedLayout } from '../../icon-grid/domain/pagedLayoutHydration'
import {
  getFootprintIndices,
  buildPersistedItemCoordinates,
} from '../../icon-grid/domain/topLevelLayout'
import { validatePersistedLayout } from '../../icon-grid/domain/layoutValidation'
import {
  getGridItemSpan,
  getId,
  type PersistedLayout,
  type PersistedPlacement,
} from '../../icon-grid/model'
import { refuse, success, type LayoutDraft, type ManualEdit, type Result } from '../contracts/index'
import { draftItems } from '../draftLayout'

const strings = (ids: (string | null)[]) => ids.filter((id): id is string => !!id)

/** W10 render-only projection. W02 stages preview.draft, never this result. On undo
 * use preview.original (including null); a visibility-only change needs no layout write.
 * Pass the effective Dock setting when absent from the settings patch. */
export function projectGroupLayout(
  preview: LayoutDraft,
  dockEnabled = preview.settings.target.dockEnabled ?? true
): Result<PersistedLayout> {
  try {
    const layout = structuredClone(preview.draft)
    if (dockEnabled) return success(layout)
    const view = materializeLayoutFromCanonicalPlacements(layout)
    const pins = strings(view.dockKeys)
    const pinned = new Set(pins)
    if (
      pinned.size !== pins.length ||
      view.slots?.some(id => id && pinned.has(id)) ||
      view.scrollGroups?.some(g => g.itemIds.some(id => pinned.has(id)))
    )
      return refuse('conflict')
    view.dockKeys = []
    delete view.hotseatEntries
    delete view.checksum
    if (!pins.length) return success(view)
    const items = draftItems(view)
    const byId = new Map(items.map(item => [getId(item), item]))
    const { columns, rows, geometryKey } = preview.measurement
    // A measured draft may include intentional blank cells and manual edits. Do not
    // re-run page compaction just to make a visibility projection.
    const grid =
      view.slots && view.columns && view.pageSize && view.geometryKey === geometryKey
        ? { slots: view.slots, columns: view.columns, rows: view.pageSize / view.columns }
        : prepareMeasuredPagedLayout({
            layout: view,
            items,
            dockKeys: pins,
            slots: view.slots ?? [],
            geometry: { key: geometryKey, columns, rows },
          })
    const size = grid.columns * grid.rows
    if (![grid.columns, grid.rows].every(n => Number.isSafeInteger(n) && n > 0 && n <= 512))
      return refuse('invalid')
    // Like the live Dock-off transition start on a fresh page. Track the entire
    // footprint and spill to further pages rather than dropping overflow pins.
    const slots = grid.slots
    let cursor = Math.ceil(slots.length / size) * size
    const occupied = new Set<number>()
    for (const id of pins) {
      const item = byId.get(id)
      if (!item) return refuse('missing')
      const span = getGridItemSpan(item)
      if (span.cols > grid.columns || span.rows > grid.rows) return refuse('conflict')
      for (;;) {
        const footprint = getFootprintIndices(cursor, span, grid.columns, size)
        if (footprint && !footprint.some(index => occupied.has(index))) {
          footprint.forEach(index => occupied.add(index))
          while (slots.length <= cursor) slots.push(null)
          slots[cursor++] = id
          break
        }
        cursor++
      }
    }
    while (slots.length % size) slots.push(null)
    if (preview.mode === 'scroll') {
      const groups = view.scrollGroups
      if (!groups?.length) return refuse('missing')
      // Same recovery group as normalizeScrollGroups when no preferred ID is supplied.
      groups[groups.length - 1].itemIds.push(...pins)
      view.scrollGroupItemsExplicit = true
    }
    delete view.placements
    Object.assign(view, {
      columns: grid.columns,
      pageSize: size,
      geometryKey,
      slots,
      coordinates: buildPersistedItemCoordinates(slots, items, size, grid.columns),
    })
    const canonical = createCanonicalLayoutSnapshot(view)
    if (!validatePersistedLayout(canonical).valid || strings(slots).length !== items.length)
      return refuse('invalid')
    return success(canonical)
  } catch {
    return refuse('invalid')
  }
}

function samePlacement(a: PersistedPlacement, b: PersistedPlacement) {
  return (
    a.page === b.page &&
    a.row === b.row &&
    a.col === b.col &&
    a.spanX === b.spanX &&
    a.spanY === b.spanY &&
    a.rank === b.rank &&
    JSON.stringify(a.container) === JSON.stringify(b.container)
  )
}

/** W10 -> W02: strip unchanged, temporarily displayed pins from group snapshots and
 * placement deltas. Pin moves and changes to the contents of pinned folders need
 * separate authority; do not interpret them as ordinary layout edits. */
export function unprojectGroupEdit(
  preview: LayoutDraft,
  edit: ManualEdit,
  dockEnabled = preview.settings.target.dockEnabled ?? true
): Result<ManualEdit> {
  if (
    edit.planId !== preview.planId ||
    edit.revision !== preview.revision ||
    edit.layoutRevision !== preview.layoutRevision ||
    edit.geometryKey !== preview.measurement.geometryKey
  )
    return refuse('conflict')
  const view = projectGroupLayout(preview, dockEnabled)
  if (!view.ok) return refuse(view.reason)
  const pins = new Set(strings(preview.draft.dockKeys))
  const protectedIds = new Set(pins)
  for (const item of preview.draft.items)
    if (item.type === 'folder' && pins.has(`folder:${item.id}`))
      item.children.forEach(id => protectedIds.add(id))
  const rendered = createCanonicalLayoutSnapshot(view.value)
  const placements = new Map(rendered.placements?.map(p => [p.id, p]))
  const result = structuredClone(edit)
  const changes: PersistedPlacement[] = []
  const seen = new Set<string>()
  for (const p of result.placements) {
    if (seen.has(p.id) || !p.container) return refuse('invalid')
    seen.add(p.id)
    const current = placements.get(p.id)
    if (!current) return refuse('missing')
    if (samePlacement(current, p)) continue
    if (
      protectedIds.has(p.id) ||
      p.container === 'dock' ||
      (typeof p.container === 'object' && pins.has(p.container.folderId))
    )
      return refuse('protected')
    changes.push(p)
  }
  if (result.groups) {
    const original = rendered.scrollGroups
    if (!original) return refuse('invalid')
    for (const g of result.groups) {
      const included = g.itemIds.filter(id => protectedIds.has(id))
      const expected =
        original.find(group => group.id === g.id)?.itemIds.filter(id => pins.has(id)) ?? []
      if (
        included.length !== expected.length ||
        expected.some((id, i) => g.itemIds[g.itemIds.length - expected.length + i] !== id)
      )
        return refuse('protected')
      g.itemIds = g.itemIds.filter(id => !pins.has(id))
    }
    if (
      original.some(
        g => g.itemIds.some(id => pins.has(id)) && !result.groups?.some(group => group.id === g.id)
      )
    )
      return refuse('protected')
  }
  return success({ ...result, placements: changes })
}
