import type { DesktopIcon } from '../../../types'
import { HIDDEN_ENTRY } from '../../../lib/hiddenIcons'
import { prepareMeasuredPagedLayout } from '../../icon-grid/domain/pagedLayoutHydration'
import { hydrateHotseatEntries } from '../../icon-grid/domain/hotseatLayout'
import { getId, makeFolderId } from '../../icon-grid/model'
import { createScrollGroup, normalizeScrollGroups } from '../../icon-grid/scroll/scrollGroupLayout'
import {
  buildPersistedLayout,
  hydrateDockKeys,
  hydrateLayout,
} from '../../icon-grid/services/layoutStore'
import { checkDraft } from '../draftLayout'
import { projectGroupLayout } from './dockProjection'
import {
  refuse,
  success,
  type LayoutDraft,
  type OperationContext,
  type Result,
} from '../contracts/index'

export interface GroupSnapshot {
  preview: LayoutDraft
  currentGroupId: string | null
  /** Local-only. Include fixed folders, special entries and any shared objects whose
   * changes would affect the other mode. Never derive grants from model input. */
  protectedIds: readonly string[]
  /** Preallocate before issuing a scope; only grant as many as the task permits.
   * Consume createdIds when staging, even if a subsequent edit removes the group. */
  reservedGroupIds: readonly string[]
  reservedFolderId?: string
  /** Only accepted classifications, not raw web evidence or arbitrary model labels. */
  classification?: readonly { id: string; purpose?: string; category?: string }[]
}

export function reserveLayoutIds(count: number) {
  if (!Number.isSafeInteger(count) || count < 0 || count > 100) throw new RangeError('count')
  const groups = [] as NonNullable<LayoutDraft['draft']['scrollGroups']>
  while (groups.length < count) groups.push(createScrollGroup('', 'grid', groups))
  return { reservedGroupIds: groups.map(g => g.id), reservedFolderId: `folder:${makeFolderId()}` }
}

export function validMeasurement({ measurement: m }: Pick<LayoutDraft, 'measurement'>) {
  return (
    !!m.geometryKey &&
    [m.columns, m.rows].every(n => Number.isSafeInteger(n) && n > 0 && n <= 512) &&
    [m.width, m.height].every(n => Number.isFinite(n) && n > 0)
  )
}

/** Call once on entering the target mode. Never fall back to the source layout.
 * Pass the same local catalog as the launchpad, not just the model-visible subset. */
export function initializeGroupLayout(
  input: Omit<LayoutDraft, 'draft' | 'edits' | 'original'>,
  layouts: Record<LayoutDraft['mode'], LayoutDraft['original']>,
  icons: DesktopIcon[],
  defaultName: (index: number) => string,
  dockEnabled = input.settings.target.dockEnabled ?? true
): Result<
  Pick<GroupSnapshot, 'preview' | 'protectedIds'> & { renderLayout: LayoutDraft['draft'] }
> {
  const { mode, measurement: m, settings } = input
  const original = layouts[mode]
  if (!validMeasurement(input) || new Set(icons.map(i => i.id)).size !== icons.length)
    return refuse('invalid')
  if (
    (original?.revision ?? 0) !== input.layoutRevision ||
    (settings.target.launchpadGridViewMode ?? mode) !== mode
  )
    return refuse('conflict')
  try {
    // Hydration intentionally drops missing icons for the live grid. A scoped preview must
    // not turn an incomplete catalog (e.g. hidden or unavailable items) into a deletion.
    if (original) {
      const catalog = new Set(icons.map(i => i.id))
      const stored = original.items
        .flatMap(i => (i.type === 'icon' ? [i.key] : i.type === 'folder' ? i.children : []))
        .map(key => key.replace(/^(desktop|customapp):/, ''))
      if (new Set(stored).size !== stored.length) return refuse('invalid')
      if (stored.some(key => !catalog.has(key))) return refuse('conflict')
    }
    const { items, layout } = hydrateLayout(icons, original)
    const ids = items.map(getId)
    const dock = hydrateDockKeys(ids, layout?.dockKeys)
    // Visibility is not ownership. Keep sparse cells and placeholders in the durable
    // baseline, and fail closed if hydration would silently drop a pinned item.
    const storedDock =
      layout?.dockKeys.map(id => id?.replace(/^(desktop|customapp):/, '') ?? null) ?? []
    if (storedDock.filter(id => id !== null).length !== dock.length) return refuse('conflict')
    const slots = (layout?.slots ?? []).map(id => id?.replace(/^(desktop|customapp):/, '') ?? null)
    const groups =
      mode === 'scroll'
        ? normalizeScrollGroups({
            groups: layout?.scrollGroups,
            outerItemIds: ids.filter(id => !dock.includes(id)),
            legacySlots: slots,
            legacyPageSize: layout?.pageSize ?? Math.max(1, slots.length),
            hasExplicitItems: layout?.scrollGroupItemsExplicit === true,
            defaultName,
          })
        : undefined
    const grid = prepareMeasuredPagedLayout({
      layout,
      items,
      dockKeys: dock,
      slots,
      geometry: { key: m.geometryKey, columns: m.columns, rows: m.rows },
    })
    const draft = buildPersistedLayout(
      items,
      grid.slots,
      storedDock,
      grid.columns * grid.rows,
      grid.columns,
      m.geometryKey,
      groups,
      layout?.folderProfileId,
      hydrateHotseatEntries(layout?.hotseatEntries, dock, ids)
    )
    if (groups) draft.scrollGroupItemsExplicit = true
    checkDraft(
      draft,
      icons.map(icon => icon.id)
    )
    const preview = structuredClone({ ...input, original, draft, edits: [] })
    const render = projectGroupLayout(preview, settings.target.dockEnabled ?? dockEnabled)
    if (!render.ok) return refuse(render.reason)
    return success({
      preview,
      renderLayout: render.value,
      protectedIds: [
        ...new Set([
          ...dock,
          ...icons.filter(i => i.hiddenEntry || i.item_type === 'special').map(i => i.id),
        ]),
      ],
    })
  } catch {
    return refuse('invalid')
  }
}

/** Keep arbitrary user labels as data, never send path-like labels or control text to the model. */
export function publicLabel(name: string) {
  return /(?:[a-z]:[\\/]|\\\\|^\/|[\p{Cc}\p{Cf}])/iu.test(name) ? '…' : name.slice(0, 80)
}

export function protection(snapshot: GroupSnapshot, context: OperationContext) {
  const layout = snapshot.preview.draft
  const protectedIds = new Set([
    HIDDEN_ENTRY,
    ...snapshot.protectedIds,
    ...context.scope.protectedIds,
    ...layout.dockKeys,
    ...(snapshot.preview.original?.dockKeys ?? []).map(
      id => id?.replace(/^(desktop|customapp):/, '') ?? null
    ),
  ])
  const allowed = new Set(context.scope.allowedIds)
  const children = new Map<string, string[]>()
  for (const item of layout.items) {
    if (item.type === 'widget') protectedIds.add(`widget:${item.id}`)
    if (item.type !== 'folder') continue
    const id = `folder:${item.id}`
    children.set(id, item.children)
    if (
      protectedIds.has(item.id) ||
      protectedIds.has(id) ||
      item.children.some(key => protectedIds.has(key))
    ) {
      protectedIds.add(id)
      item.children.forEach(key => protectedIds.add(key))
    }
  }
  const visible = (id: string) =>
    allowed.has(id) && !protectedIds.has(id) && !/[\\/\p{Cc}]/u.test(id)
  return { protectedIds, visible, children }
}
