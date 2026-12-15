import { getGridItemSpan, getId, type GridItem, type PersistedLayout } from '../icon-grid/model'
import { buildTopLevelOccupancy, normalizeOuterSlots } from '../icon-grid/domain/topLevelLayout'
import { compareShortcutUsage, type ShortcutUsageState } from '../../lib/search/shortcutUsage'

export interface Arrangement {
  style?: 'zones' | 'folders_only' | 'balanced'
  priority?: string[]
  frequent?: string[]
  originalRow?: Array<string | null>
  automaticFolders?: ReadonlySet<string>
}

// Only the ordering is used locally. A single launch is not a useful habit signal.
export function frequentShortcuts(usage: ShortcutUsageState) {
  if (!usage.enabled) return []
  return Object.keys(usage.entries)
    .filter(id => usage.entries[id].launchCount > 1)
    .sort((a, b) => compareShortcutUsage(usage, a, b))
}

function usageRank(item: GridItem, ranks: Map<string, number>) {
  const rank = (id: string) => ranks.get(id) ?? ranks.size
  if (item.kind === 'folder')
    return item.children.reduce((best, child) => Math.min(best, rank(child.key)), ranks.size)
  return rank(getId(item))
}

// Place a row of direct shortcuts above coherent blocks of folders and loose
// items. Explicit priorities outrank launch history; ties keep visual order.
export function layoutSections(
  items: GridItem[],
  order: PersistedLayout['slots'],
  columns: number,
  arrangement: Arrangement
) {
  const priority = new Map(arrangement.priority?.map((id, index) => [id, index]))
  const history = new Map(arrangement.frequent?.map((id, index) => [id, index]))
  const positions = new Map(order?.map((id, index) => [id, index]))
  const ranked = items
    .map(item => ({
      item,
      id: getId(item),
      usage: usageRank(item, history),
      position: positions.get(getId(item)) ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => a.usage - b.usage || a.position - b.position)
  const leading = ranked
    .filter(entry => priority.has(entry.id))
    .sort((a, b) => priority.get(a.id)! - priority.get(b.id)!)
  const rest = ranked.filter(entry => !priority.has(entry.id))
  const folders = rest
    .filter(({ item }) => item.kind === 'folder')
    .sort((a, b) => {
      const left = getGridItemSpan(a.item)
      const right = getGridItemSpan(b.item)
      return a.usage - b.usage || right.rows - left.rows || right.cols - left.cols
    })
  const loose = rest.filter(({ item }) => item.kind !== 'folder')
  if (!leading.length && folders.length) {
    const shortcuts = loose.filter(
      ({ item }) => item.kind === 'icon' && (!item.size || item.size === '1x1')
    )
    const hasFrequent = shortcuts.some(entry => entry.usage < history.size)
    const home = new Set(arrangement.originalRow ?? order?.slice(0, columns))
    const originalRow = shortcuts.filter(entry => home.has(entry.id))
    const keepFirstRow =
      originalRow.length >= Math.ceil(columns / 2) && !folders.some(entry => home.has(entry.id))
    if (hasFrequent || keepFirstRow) leading.push(...shortcuts.slice(0, columns))
  }
  const first = new Set(leading)
  return [leading, folders, loose.filter(entry => !first.has(entry))]
    .filter(section => section.length)
    .map(section => section.map(entry => entry.item))
}

interface Grid {
  columns: number
  pageSize: number
}

function pack(items: GridItem[], grid: Grid, origins: Map<string, number>) {
  return normalizeOuterSlots([], items, grid.pageSize, grid.columns, {
    fallbackOriginAnchorById: origins,
    spillStrategy: 'row-major-forward',
  })
}

// Avoid an isolated tile on a second row (e.g. four wide folders in six
// columns look better as two pairs). Keep the order of the section intact.
function rowBreak(section: GridItem[], columns: number) {
  const width = getGridItemSpan(section[0]).cols
  const capacity = Math.floor(columns / width)
  if (capacity < 3 || section.length <= capacity || section.length % capacity !== 1) return -1
  if (
    section.some(item => {
      const span = getGridItemSpan(item)
      return span.cols !== width || span.rows !== 1
    })
  )
    return -1
  return section.length - Math.floor((capacity + 1) / 2)
}

function alignedRows(sections: GridItem[][], grid: Grid) {
  const origins = new Map<string, number>()
  const items: GridItem[] = []
  let start = 0
  let slots: PersistedLayout['slots'] = []
  for (const section of sections) {
    const split = rowBreak(section, grid.columns)
    const width = getGridItemSpan(section[0]).cols
    const perRow = Math.max(1, Math.floor(grid.columns / width))
    const nextRow = start + Math.ceil(split / perRow) * grid.columns
    section.forEach((item, index) =>
      origins.set(getId(item), split > 0 && index >= split ? nextRow : start)
    )
    items.push(...section)
    slots = pack(items, grid, origins)
    const { cells } = buildTopLevelOccupancy(slots, items, grid.columns, grid.pageSize)
    let end = cells.length
    while (end && !cells[end - 1]) end--
    start = Math.ceil(end / grid.columns) * grid.columns
  }
  return slots
}

// A couple of icons alone on the last page are easy to miss. Move one row
// across the boundary only if both pages still have room and no tile is split.
function balanceLastPage(slots: Array<string | null>, items: GridItem[], grid: Grid) {
  const { columns, pageSize } = grid
  if (slots.length <= pageSize || pageSize < columns * 4) return slots
  const boundary = slots.length - pageSize
  const { cells } = buildTopLevelOccupancy(slots, items, columns, pageSize)
  if (cells.slice(boundary).filter(Boolean).length >= columns) return slots
  const start = boundary - columns
  const row = slots.slice(start, boundary)
  if (!row.some(Boolean) || cells.slice(start, boundary).some(id => id && !row.includes(id)))
    return slots
  if (cells.slice(-columns).some(Boolean)) return slots
  const next = slots.slice()
  next.copyWithin(boundary, start, slots.length - columns)
  next.fill(null, start, boundary)
  return next
}

function hasSparseMiddle(slots: Array<string | null>, items: GridItem[], grid: Grid) {
  const { pageSize, columns } = grid
  if (slots.length <= pageSize) return false
  const { cells } = buildTopLevelOccupancy(slots, items, columns, pageSize)
  for (let i = 0; i < cells.length - pageSize; i += pageSize) {
    if (cells.slice(i, i + pageSize).filter(Boolean).length < pageSize - columns) return true
  }
  return false
}

export function smartSlots(sections: GridItem[][], grid: Grid, explicit = false) {
  const items = sections.flat()
  const start = new Map(items.map(item => [getId(item), 0]))
  let dense = pack(items, grid, start)
  if (grid.pageSize % grid.columns !== 0) return dense
  // A large tile cannot straddle a page boundary. If an inferred shortcut row
  // would cost a page, try placing folders first. Never override explicit intent.
  if (!explicit && dense.length > grid.pageSize && sections[1]?.[0].kind === 'folder') {
    const alternative = pack([sections[1], sections[0], ...sections.slice(2)].flat(), grid, start)
    if (alternative.length < dense.length) dense = alternative
  }
  const aligned = sections.length ? alignedRows(sections, grid) : dense
  const result =
    aligned.length > dense.length || hasSparseMiddle(aligned, items, grid) ? dense : aligned
  return balanceLastPage(result, items, grid)
}
