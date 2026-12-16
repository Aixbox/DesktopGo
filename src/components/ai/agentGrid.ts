import { getGridItemSpan, getId, type GridItem, type PersistedLayout } from '../icon-grid/model'
import { buildTopLevelOccupancy } from '../icon-grid/domain/topLevelLayout'
import { buildScrollGroupEntries } from '../icon-grid/scroll/scrollGroupLayout'
import { draftItems, initialLayout } from './draftLayout'
import type { GridPlacement } from './gridPlacement'
import type { OrganizeSnapshot } from './organizePlan'

// Keep aliases stable for one run, even if grouping reorders or removes folders.
export function createGridReferences() {
  const folders = new Map<string, string>()
  const widgets = new Map<string, string>()
  return (snapshot: OrganizeSnapshot) => {
    const refs = new Map(snapshot.icons.map((icon, i) => [icon.key, 'i' + (i + 1)]))
    for (const item of initialLayout(snapshot).items) {
      if (item.type === 'icon') continue
      const id = item.type + ':' + item.id
      const aliases = item.type === 'folder' ? folders : widgets
      if (!aliases.has(id)) aliases.set(id, item.type[0] + (aliases.size + 1))
      refs.set(id, aliases.get(id)!)
    }
    return refs
  }
}

type Cells = Array<string | null>

function homeSummary(slots: Cells, cells: Cells, columns: number, pageSize: number) {
  const counts = { folders: 0, icons: 0, widgets: 0 }
  function kind(id: string | null) {
    if (!id) return '.'
    if (id.startsWith('folder:')) return 'F'
    return id.startsWith('widget:') ? 'W' : 'I'
  }
  for (const id of slots.slice(0, pageSize)) {
    if (!id) continue
    const type = kind(id)
    if (type === 'F') counts.folders++
    else if (type === 'W') counts.widgets++
    else counts.icons++
  }
  const rows: string[] = []
  for (let i = 0; i < pageSize; i += columns)
    rows.push(
      cells
        .slice(i, Math.min(i + columns, pageSize))
        .map(kind)
        .join('')
    )
  return {
    ...counts,
    foldersOnly: counts.folders > 0 && !counts.icons && !counts.widgets,
    rows,
  }
}

interface GridQuery {
  refs: ReadonlyMap<string, string>
  page: number
  startRow?: number
  pageLimit?: number
}

function rowsPerRead(columns: number, pageLimit = 100) {
  // Grid labels use less space than full icon records. Keep each read within
  // the model's batch budget, including on long scroll grids.
  const cells = pageLimit <= 12 ? pageLimit * 2 : pageLimit * 5
  return Math.max(1, Math.floor(cells / columns))
}

export function placementFeedback(
  layout: PersistedLayout,
  placement: GridPlacement,
  pageLimit?: number
) {
  const { slots, pageSize, columns } = layout
  if (!slots || !pageSize || !columns) return
  const { refs, runs } = placement
  const first = runs[0].keys[0]
  const index = slots.findIndex(id => id && refs.get(id) === first)
  if (index < 0) return
  const row = Math.floor((index % pageSize) / columns)
  const limit = rowsPerRead(columns, pageLimit)
  return {
    refs,
    page: Math.floor(index / pageSize) + 1,
    startRow: row - (row % limit) + 1,
    pageLimit,
  }
}

// Count a contact only between distinct tiles. A wide folder cannot be its
// own neighbour. A continuous aisle is different from a one-cell hole.
function spacing(cells: Cells, columns: number, start: number, end: number) {
  const touching = new Set<string>()
  const holes: number[][] = []
  const emptyRows: number[] = []
  const emptyColumns = new Set(Array.from({ length: columns }, (_, i) => i + 1))
  for (let index = 0; index < cells.length; index++) {
    const id = cells[index]
    const row = Math.floor(index / columns) + 1
    const col = (index % columns) + 1
    const left = col > 1 && cells[index - 1]
    const right = col < columns && cells[index + 1]
    const neighbours = [left, right, cells[index - columns], cells[index + columns]]
    if (id) {
      emptyColumns.delete(col)
      if (neighbours.some(other => other && other !== id)) touching.add(id)
    } else if (index >= start && index < end && neighbours.every(Boolean)) holes.push([row, col])
  }
  for (let i = start; i < end; i += columns) {
    if (!cells.slice(i, i + columns).some(Boolean)) emptyRows.push(Math.floor(i / columns) + 1)
  }
  const visible = new Set(cells.slice(start, end))
  const isolated = [...visible].filter(id => id && !touching.has(id))
  return { emptyRows, emptyColumns: [...emptyColumns], holes, isolated }
}

function gridLegend(
  visible: Set<string | null>,
  items: GridItem[],
  snapshot: OrganizeSnapshot,
  { refs, pageLimit = 100 }: GridQuery
) {
  const icons = new Map(snapshot.icons.map(icon => [icon.key, icon]))
  const byId = new Map(items.map(item => [getId(item), item]))
  const labels: Record<string, string> = {}
  const spans: Record<string, string> = {}
  const categories = new Map<string, string[]>()
  const labelLimit = pageLimit <= 6 ? 6 : Math.min(40, pageLimit * 2)
  for (const id of visible) {
    if (!id) continue
    const item = byId.get(id)!
    const ref = refs.get(id)!
    if (item.kind === 'icon') {
      const icon = icons.get(id)
      labels[ref] = icon?.name.slice(0, labelLimit) ?? ''
      const category = icon?.category?.slice(0, labelLimit)
      if (category && pageLimit > 8) {
        if (!categories.has(category)) categories.set(category, [])
        categories.get(category)!.push(ref)
      }
    } else {
      labels[ref] = (item.kind === 'folder' ? item.name : item.label).slice(0, labelLimit)
    }
    const { cols, rows } = getGridItemSpan(item)
    if (cols > 1 || rows > 1) spans[ref] = cols + 'x' + rows
  }
  return { labels, spans, byCategory: categories.size ? Object.fromEntries(categories) : undefined }
}

function describeGrid(
  cells: Cells,
  columns: number,
  items: GridItem[],
  snapshot: OrganizeSnapshot,
  query: GridQuery
) {
  const { refs, page, startRow = 1, pageLimit } = query
  const height = Math.ceil(cells.length / columns)
  if (!Number.isSafeInteger(startRow) || startRow < 1 || startRow > Math.max(1, height))
    throw new Error('Invalid start_row for this grid')
  const rowLimit = rowsPerRead(columns, pageLimit)
  const start = (startRow - 1) * columns
  const end = Math.min(cells.length, start + rowLimit * columns)
  const visible = new Set(cells.slice(start, end))
  const keys = cells.map(id => (id ? (refs.get(id) ?? '?') : null))
  const rows: string[] = []
  for (let i = start; i < end; i += columns)
    rows.push(
      keys
        .slice(i, i + columns)
        .map(key => key ?? '.')
        .join(' ')
    )
  return {
    page,
    columns,
    height,
    startRow,
    rows,
    ...gridLegend(visible, items, snapshot, query),
    ...spacing(keys, columns, start, end),
    nextRow: end < cells.length ? startRow + rowLimit : null,
  }
}

function scrollSummary(snapshot: OrganizeSnapshot, query?: GridQuery) {
  const { columns, scrollGroups } = initialLayout(snapshot)
  const grids = scrollGroups?.map(grid => ({ name: grid.name, items: grid.itemIds.length }))
  if (!query || !columns || !scrollGroups?.length) return { grids }
  const group = scrollGroups[query.page - 1]
  if (!group) throw new Error('Unknown scroll grid')
  const items = draftItems(initialLayout(snapshot))
  const byId = new Map(items.map(item => [getId(item), item]))
  const entries = buildScrollGroupEntries(group.itemIds, byId, columns)
  const width = entries.reduce((n, e) => Math.max(n, e.span.cols), columns)
  const height = entries.reduce((n, e) => Math.max(n, e.row + e.span.rows), 0)
  const slots = Array<string | null>(width * height).fill(null)
  for (const entry of entries) slots[entry.localIndex] = entry.id
  const { cells } = buildTopLevelOccupancy(slots, items, width, slots.length)
  return { grids, grid: describeGrid(slots.length ? cells : [], width, items, snapshot, query) }
}

export function layoutSummary(snapshot: OrganizeSnapshot, includeHome: boolean, query?: GridQuery) {
  if (snapshot.scope === 'scroll') return scrollSummary(snapshot, query)
  const layout = initialLayout(snapshot)
  const { columns, pageSize, slots } = layout
  if (!slots || !pageSize) return {}
  const itemsPerPage = Array<number>(Math.max(1, Math.ceil(slots.length / pageSize))).fill(0)
  slots.forEach((id, index) => {
    if (id) itemsPerPage[Math.floor(index / pageSize)]++
  })
  if (!columns) return { pageSize, itemsPerPage }
  const items = draftItems(layout)
  const { cells } = buildTopLevelOccupancy(slots, items, columns, pageSize)
  const occupiedCells = itemsPerPage.map(() => 0)
  cells.forEach((id, index) => {
    if (id) occupiedCells[Math.floor(index / pageSize)]++
  })
  const summary = { columns, pageSize, itemsPerPage, occupiedCells }
  const small = query?.pageLimit !== undefined && query.pageLimit <= 6
  const home = includeHome && !small ? homeSummary(slots, cells, columns, pageSize) : undefined
  if (!query) return { ...summary, home }
  const { page, refs } = query
  if (!Number.isSafeInteger(page) || page < 1 || page > itemsPerPage.length)
    throw new Error('Invalid page. Use a page from itemsPerPage, starting at 1.')
  const start = (page - 1) * pageSize
  const pageCells = Array.from({ length: pageSize }, (_, i) => cells[start + i] ?? null)
  const grid = describeGrid(pageCells, columns, items, snapshot, query)
  if (small) return { ...summary, grid }
  const firstRowAnchors = slots.slice(0, columns).map(id => {
    if (!id) return null
    if (id.startsWith('folder:')) return id
    return id.startsWith('widget:') ? 'widget' : refs.get(id)
  })
  return { ...summary, home, firstRowAnchors, grid }
}
