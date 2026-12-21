import type { TileSize, GridItem } from '../model'
import { getGridItemSpan, getId } from '../model'
import { resolveOuterItemIds } from './dock'
import { filterItemsByIds } from './gridItems'
import { compactEmptyPages } from './slots'
import { buildTopLevelOccupancy, getFootprintIndices, normalizeOuterSlots } from './topLevelLayout'
import { folderSizeFromSpan } from './folderResizePolicy'

export interface ItemResizePlanInput {
  items: GridItem[]
  slots: Array<string | null>
  itemId: string
  size: TileSize
  columns: number
  pageSize: number
  dockKeys?: Array<string | null>
}

export interface ItemResizePlan {
  itemId: string
  previousSize: TileSize
  size: TileSize
  items: GridItem[]
  slots: Array<string | null>
  anchorIndex: number
}

/**
 * Build a discardable resize plan. Only bottom-row folders grow upward,
 * with displaced neighbors searching for vacancies one row above them first.
 */
export const planItemResize = ({
  items,
  slots,
  itemId,
  size: requestedSize,
  columns: rawColumns,
  pageSize: rawPageSize,
  dockKeys = [],
}: ItemResizePlanInput): ItemResizePlan | null => {
  const source = items.find(item => getId(item) === itemId)
  if (
    !source ||
    source.kind === 'widget' ||
    dockKeys.includes(itemId) ||
    (source.size ?? '1x1') === requestedSize
  )
    return null

  const columns = Math.max(1, Math.floor(rawColumns))
  const pageSize = Math.max(1, Math.floor(rawPageSize))
  const sourceAnchorIndex = slots.indexOf(itemId)
  if (sourceAnchorIndex < 0) return null

  const currentSpan = getGridItemSpan(source)
  const requestedSpan = getGridItemSpan({ ...source, size: requestedSize })
  const localAnchor = sourceAnchorIndex % pageSize
  const pageStart = sourceAnchorIndex - localAnchor
  const rowsAvailable = Math.floor(pageSize / columns) - Math.floor(localAnchor / columns)
  const growUp =
    source.kind === 'folder' &&
    requestedSpan.rows === 2 &&
    rowsAvailable === 1 &&
    localAnchor >= columns
  const anchorIndex = growUp ? sourceAnchorIndex - columns : sourceAnchorIndex
  const nextSpan = {
    cols: Math.min(requestedSpan.cols, columns - (localAnchor % columns)),
    rows: growUp ? requestedSpan.rows : Math.min(requestedSpan.rows, rowsAvailable),
  }
  if (nextSpan.cols < 1 || nextSpan.rows < 1) return null
  if (nextSpan.cols === currentSpan.cols && nextSpan.rows === currentSpan.rows) return null
  const footprint = getFootprintIndices(anchorIndex, nextSpan, columns, pageSize)
  if (!footprint) return null
  const size = folderSizeFromSpan(nextSpan)
  const nextItems = items.map(item => (getId(item) === itemId ? { ...item, size } : item))
  const outerIds = resolveOuterItemIds(nextItems.map(getId), dockKeys)
  const nextOuterItems = filterItemsByIds(nextItems, outerIds)
  const preferredAnchorById = new Map([[itemId, anchorIndex]])
  const fallbackOriginAnchorById = new Map<string, number>()
  if (growUp) {
    // Find blockers by occupied cell, including the non-anchor cells of larger tiles.
    const { cells, anchorIndexById } = buildTopLevelOccupancy(slots, items, columns, pageSize)
    for (const index of footprint) {
      const neighborId = cells[index]
      if (!neighborId || neighborId === itemId) continue
      const neighborAnchor = anchorIndexById.get(neighborId)
      if (neighborAnchor !== undefined && neighborAnchor - columns >= pageStart) {
        fallbackOriginAnchorById.set(neighborId, neighborAnchor - columns)
      }
    }
  }
  const normalizedSlots = normalizeOuterSlots(slots, nextOuterItems, pageSize, columns, {
    preferredAnchorById,
    fallbackOriginAnchorById,
    spillStrategy: 'same-page-first',
  })

  const nextSlots = compactEmptyPages(normalizedSlots, pageSize)
  return {
    itemId,
    previousSize: source.size ?? '1x1',
    size,
    items: nextItems,
    slots: nextSlots,
    anchorIndex: nextSlots.indexOf(itemId),
  }
}
