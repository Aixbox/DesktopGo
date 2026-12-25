import {
  getId,
  type GridItem,
  type PersistedLayout,
  type ScrollGroupMeta,
} from '../icon-grid/model'
import { normalizeScrollGroups } from '../icon-grid/scroll/scrollGroupLayout'
import { normalizeDockKeys } from '../icon-grid/domain/dock'
import { hydrateHotseatEntries } from '../icon-grid/domain/hotseatLayout'
import { prepareMeasuredPagedLayout } from '../icon-grid/domain/pagedLayoutHydration'
import type { LaunchpadLayoutScope } from '../icon-grid/services/layoutStore'
import type { LaunchpadGridViewMode } from '../../types'

type LayoutStore = typeof import('../icon-grid/services/layoutStore')

export const resolveAiOrganizeLayoutScope = (
  viewMode: LaunchpadGridViewMode
): LaunchpadLayoutScope => (viewMode === 'scroll' ? 'scroll' : 'paged')

interface BuildAiOrganizeLayoutWriteOptions {
  viewMode: LaunchpadGridViewMode
  items: GridItem[]
  baselineLayout: PersistedLayout | null
  defaultScrollGroupName: (index: number) => string
}

export interface AiOrganizeLayoutWrite {
  scope: LaunchpadLayoutScope
  scrollGroups?: ScrollGroupMeta[]
}

interface WriteAiOrganizeLayoutStateOptions extends BuildAiOrganizeLayoutWriteOptions {
  dockKeys?: Array<string | null>
}

const normalizeLegacySlotIds = (slots: Array<string | null> | null | undefined) =>
  (slots ?? []).map(itemId => (itemId ? itemId.replace(/^(desktop|customapp):/, '') : null))

export const buildAiOrganizeLayoutWrite = ({
  viewMode,
  items,
  baselineLayout,
  defaultScrollGroupName,
}: BuildAiOrganizeLayoutWriteOptions): AiOrganizeLayoutWrite => {
  const scope = resolveAiOrganizeLayoutScope(viewMode)
  if (scope === 'paged') return { scope }

  const legacySlots = normalizeLegacySlotIds(baselineLayout?.slots)
  const scrollGroups = normalizeScrollGroups({
    groups: baselineLayout?.scrollGroups,
    outerItemIds: items.map(getId),
    legacySlots,
    legacyPageSize: baselineLayout?.pageSize ?? Math.max(1, legacySlots.length),
    hasExplicitItems: baselineLayout?.scrollGroupItemsExplicit === true,
    defaultName: defaultScrollGroupName,
  })
  return {
    scope,
    scrollGroups: placeNewAiFolders(scrollGroups, items, baselineLayout),
  }
}

// Prefer the source of the first child; only unplaced imports fall back to the first grid.
const placeNewAiFolders = (
  scrollGroups: ScrollGroupMeta[],
  items: GridItem[],
  baselineLayout: PersistedLayout | null
): ScrollGroupMeta[] => {
  const baselineFolderIds = new Set(
    (baselineLayout?.items ?? []).filter(item => item.type === 'folder').map(item => item.id)
  )
  const owner = new Map<string, number>()
  baselineLayout?.scrollGroups?.forEach((group, index) => {
    group.itemIds.forEach(id => owner.set(id, index))
  })
  for (const item of baselineLayout?.items ?? []) {
    if (item.type !== 'folder') continue
    const index = owner.get(`folder:${item.id}`)
    if (index !== undefined) item.children.forEach(id => owner.set(id, index))
  }
  const inserted = scrollGroups.map(() => [] as string[])
  for (const item of items) {
    if (item.kind !== 'folder' || baselineFolderIds.has(item.id)) continue
    const source = item.children.find(child => owner.has(child.key))
    inserted[source ? owner.get(source.key)! : 0].push(getId(item))
  }
  const added = new Set(inserted.flat())
  if (!added.size) return scrollGroups
  return scrollGroups.map((group, index) => ({
    ...group,
    itemIds: [...inserted[index], ...group.itemIds.filter(id => !added.has(id))],
  }))
}

export const prepareOrganizedLayout = ({
  viewMode,
  items,
  baselineLayout,
  defaultScrollGroupName,
  dockKeys,
}: WriteAiOrganizeLayoutStateOptions) => {
  const ids = items.map(getId)
  const dock = normalizeDockKeys(dockKeys ?? baselineLayout?.dockKeys, ids)
  const { scope, scrollGroups } = buildAiOrganizeLayoutWrite({
    viewMode,
    items: items.filter(item => !dock.includes(getId(item))),
    baselineLayout,
    defaultScrollGroupName,
  })
  const { pageSize, columns, geometryKey } = baselineLayout ?? {}
  const prepared =
    pageSize && columns
      ? prepareMeasuredPagedLayout({
          layout: null,
          items,
          dockKeys: dock,
          slots: [],
          geometry: { key: geometryKey ?? '', columns, rows: Math.ceil(pageSize / columns) },
        })
      : null
  return {
    scope,
    items,
    scrollGroups,
    slots: prepared?.slots ?? [],
    pageSize: prepared ? prepared.columns * prepared.rows : undefined,
    columns: prepared?.columns,
    geometryKey,
    dock,
    hotseat: hydrateHotseatEntries(baselineLayout?.hotseatEntries, dock, ids),
  }
}

export const writeAiOrganizeLayoutState = async (options: WriteAiOrganizeLayoutStateOptions) => {
  const { writeLayout }: Pick<LayoutStore, 'writeLayout'> =
    await import('../icon-grid/services/layoutStore')
  const prepared = prepareOrganizedLayout(options)
  await writeLayout(
    prepared.items,
    prepared.slots,
    prepared.dock,
    prepared.pageSize,
    prepared.columns,
    prepared.geometryKey,
    prepared.scrollGroups,
    prepared.scope,
    options.baselineLayout?.folderProfileId,
    prepared.hotseat,
    options.baselineLayout?.revision ?? 0
  )
}
