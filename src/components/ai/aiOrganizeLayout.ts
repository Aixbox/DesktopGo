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
    scrollGroups: prependNewAiFoldersToFirstScrollGroup(scrollGroups, items, baselineLayout),
  }
}

/**
 * AI 重组后新建的文件夹应出现在布局最前面。normalizeScrollGroups 的恢复逻辑会把
 * 旧槽位/旧分组里没有的 id 追加到最后一个网格（也就是「整理结果跑到最后一页」的
 * 滚动模式版本），这里把本次新建的文件夹统一前置到第一个网格开头，与分页模式的
 * 「新文件夹在前」一致；用户已有的文件夹不在本次新建集合里，保持原位。
 */
const prependNewAiFoldersToFirstScrollGroup = (
  scrollGroups: ScrollGroupMeta[],
  items: GridItem[],
  baselineLayout: PersistedLayout | null
): ScrollGroupMeta[] => {
  const baselineFolderIds = new Set(
    (baselineLayout?.items ?? []).filter(item => item.type === 'folder').map(item => item.id)
  )
  const newFolderIds = items
    .filter(item => item.kind === 'folder' && !baselineFolderIds.has(item.id))
    .map(getId)
  if (newFolderIds.length === 0 || scrollGroups.length === 0) return scrollGroups

  const newFolderIdSet = new Set(newFolderIds)
  const stripped = scrollGroups.map(group => ({
    ...group,
    itemIds: group.itemIds.filter(itemId => !newFolderIdSet.has(itemId)),
  }))
  stripped[0] = {
    ...stripped[0],
    itemIds: [...newFolderIds, ...stripped[0].itemIds],
  }
  return stripped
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
