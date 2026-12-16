import { getGridItemSpan, getId, type GridItem, type PersistedLayout } from '../icon-grid/model'
import {
  buildTopLevelOccupancy,
  getFootprintIndices,
  normalizeOuterSlots,
} from '../icon-grid/domain/topLevelLayout'
import { getLayoutNormalizationMetrics } from '../icon-grid/domain/gridGeometry'
import { placeItemsInScrollGroup } from '../icon-grid/scroll/scrollGroupLayout'
import { buildAiOrganizeLayoutWrite } from './aiOrganizeLayout'
import type { DraftChange } from './draftLayout'
import { layoutSections, smartSlots, type Arrangement } from './smartLayout'
import { zonedSlots } from './zonedLayout'
import { placeGridRuns } from './gridPlacement'

// Catalog order can differ from the user's visual order. Keep the current order
// within each kind and append newly created folders after the preceding batch.
function compactOrder(items: GridItem[], slots: PersistedLayout['slots']) {
  const rank = new Map(slots?.map((id, index) => [id, index]))
  const order = (item: GridItem) => rank.get(getId(item)) ?? slots?.length ?? 0
  return [...items].sort(
    (a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || order(a) - order(b)
  )
}

function scrollPositions(layout: PersistedLayout, outer: GridItem[], change: DraftChange) {
  const { scrollGroups } = buildAiOrganizeLayoutWrite({
    viewMode: 'scroll',
    items: outer,
    baselineLayout: {
      ...layout,
      scrollGroupItemsExplicit: layout.scrollGroupItemsExplicit ?? Boolean(layout.scrollGroups),
    },
    defaultScrollGroupName: i => `网格 ${i + 1}`,
  })
  if (change.arrange) {
    const byId = new Map(outer.map(item => [getId(item), item]))
    const order = layout.scrollGroups?.flatMap(grid => grid.itemIds) ?? layout.slots
    return scrollGroups!.map(group => {
      const members = group.itemIds.map(id => byId.get(id)!)
      const sections = layoutSections(members, order, layout.columns ?? 6, change.arrange!)
      return { ...group, itemIds: sections.flat().map(getId) }
    })
  }
  if (!change.compact) return scrollGroups!
  // Named scroll grids have no page capacity. Keep their membership, including
  // empty user-created sections, and put folders first inside each grid.
  const order = compactOrder(
    outer,
    layout.scrollGroups?.flatMap(grid => grid.itemIds) ?? layout.slots
  )
  const rank = new Map(order.map((item, index) => [getId(item), index]))
  return scrollGroups!.map(group => ({
    ...group,
    itemIds: [...group.itemIds].sort((a, b) => rank.get(a)! - rank.get(b)!),
  }))
}

function moveOnGrid(
  layout: PersistedLayout,
  outer: GridItem[],
  change: DraftChange,
  scroll: boolean
) {
  const keys = change.destination === 'grid' ? (change.keys ?? []) : []
  const page = (change.page ?? 1) - 1
  const position = (change.position ?? 1) - 1
  if (!Number.isSafeInteger(page) || page < 0 || !Number.isSafeInteger(position) || position < 0)
    throw new Error('Page and position start at 1')
  let grids = scroll ? scrollPositions(layout, outer, change) : undefined
  if (grids && keys.length) {
    if (!grids[page]) throw new Error('Unknown scroll grid')
    grids = placeItemsInScrollGroup(grids, grids[page].id, keys)
    const ordered = grids[page].itemIds.filter(id => !keys.includes(id))
    if (position > ordered.length) throw new Error('Invalid target position')
    ordered.splice(position, 0, ...keys)
    grids[page] = { ...grids[page], itemIds: ordered }
  }
  return { grids, keys: scroll ? [] : keys, page, position }
}

function firstOpenAnchor(
  slots: PersistedLayout['slots'],
  items: GridItem[],
  id: string,
  start: number,
  pageSize: number,
  columns: number
) {
  const item = items.find(item => getId(item) === id)
  if (!item) throw new Error('Unknown layout item')
  const span = getGridItemSpan(item)
  const { cells } = buildTopLevelOccupancy(slots ?? [], items, columns, pageSize)
  for (let anchor = start; anchor < start + pageSize; anchor++) {
    const cellsNeeded = getFootprintIndices(anchor, span, columns, pageSize)
    if (cellsNeeded?.every(index => !cells[index] || cells[index] === id)) return anchor
  }
  throw new Error('No free space on this page. Specify an exact position to move other items.')
}

function unmeasuredSlots(
  layout: PersistedLayout,
  ids: string[],
  keys: string[],
  position: number,
  compact?: boolean
) {
  if (compact) return ids
  const available = new Set(ids.filter(id => !keys.includes(id)))
  const retained = (layout.slots ?? []).filter((id): id is string => !!id && available.delete(id))
  const slots = [...available, ...retained]
  if (keys.length && position > slots.length) throw new Error('Invalid target position')
  slots.splice(position, 0, ...keys)
  return slots
}

function arrangedPositions(
  layout: PersistedLayout,
  outer: GridItem[],
  arrange: Arrangement,
  scroll: boolean
) {
  const { style, priority } = arrange
  const { columns, pageSize } = layout
  const explicitZones = style === 'zones' || style === 'folders_only'
  if (explicitZones && (scroll || !columns || !pageSize))
    throw new Error('This style requires a measured paged layout. Use balanced for scroll grids.')
  const sections = layoutSections(outer, layout.slots, columns ?? 6, arrange)
  if (!columns || !pageSize) return { slots: sections.flat().map(getId), columns, pageSize }
  const grid = getLayoutNormalizationMetrics(outer, columns, pageSize)
  const slots = explicitZones
    ? zonedSlots(sections.flat(), grid, style === 'folders_only')
    : undefined
  return { slots: slots ?? smartSlots(sections, grid, Boolean(priority?.length)), ...grid }
}

export function draftPositions(
  layout: PersistedLayout,
  outer: GridItem[],
  change: DraftChange,
  scroll: boolean
) {
  if (change.placement) {
    if (scroll)
      throw new Error('Scroll grids use order, not coordinates. Use arrange_layout with priority.')
    const slots = placeGridRuns(layout, outer, change.placement)
    return { slots, columns: layout.columns, pageSize: layout.pageSize, grids: undefined }
  }
  const { grids, keys, page, position } = moveOnGrid(layout, outer, change, scroll)
  if (change.arrange) return { ...arrangedPositions(layout, outer, change.arrange, scroll), grids }
  const items = change.compact ? compactOrder(outer, layout.slots) : outer
  const ids = items.map(getId)
  if (!layout.columns || !layout.pageSize) {
    if (keys.length && page > 0) throw new Error('Page geometry unavailable')
    return {
      slots: unmeasuredSlots(layout, ids, keys, position, change.compact),
      grids,
      columns: layout.columns,
      pageSize: layout.pageSize,
    }
  }
  const { columns, pageSize } = getLayoutNormalizationMetrics(
    items,
    layout.columns,
    layout.pageSize
  )
  const preferredAnchorById = new Map<string, number>()
  if (keys.length) {
    if (page > Math.ceil((layout.slots?.length ?? 0) / pageSize) || position >= pageSize)
      throw new Error('Invalid target page or position')
    const start = page * pageSize
    const anchor =
      change.moveFolder !== undefined && change.position === undefined
        ? firstOpenAnchor(layout.slots, items, keys[0], start, pageSize, columns)
        : start + position
    if (keys.length > 1) {
      const moving = new Set(keys)
      const fixed = (layout.slots ?? []).map(id => (id && moving.has(id) ? null : id))
      const origins = new Map(keys.map(id => [id, anchor]))
      const slots = normalizeOuterSlots(fixed, items, pageSize, columns, {
        fallbackOriginAnchorById: origins,
        spillStrategy: 'row-major-forward',
      })
      return { slots, grids, columns, pageSize }
    }
    preferredAnchorById.set(keys[0], anchor)
  }
  // Without an origin the grid appends after the last anchor. Start new items
  // at zero instead; full organization also releases the old sparse anchors.
  const source = change.compact ? [] : layout.slots
  const anchored = new Set(source)
  const fallbackOriginAnchorById = new Map(ids.filter(id => !anchored.has(id)).map(id => [id, 0]))
  const slots = normalizeOuterSlots(source, items, pageSize, columns, {
    preferredAnchorById,
    fallbackOriginAnchorById,
    spillStrategy: change.compact ? 'row-major-forward' : 'same-page-first',
  })
  for (const [id, index] of preferredAnchorById)
    if (slots[index] !== id) throw new Error('Target position is unavailable')
  return { slots, grids, columns, pageSize }
}
