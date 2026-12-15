import { getGridItemSpan, getId, type GridItem } from '../icon-grid/model'
import { getFootprintIndices, normalizeOuterSlots } from '../icon-grid/domain/topLevelLayout'
import { smartSlots } from './smartLayout'

type Grid = { columns: number; pageSize: number }
type Tile = { item: GridItem; row: number; col: number }
type Band = { tiles: Tile[]; height: number; width: number }

function emptyBand(): Band {
  return { tiles: [], height: 0, width: 0 }
}

// Pack locally so neither a folder nor a wide shortcut can straddle the gutter.
function placeHalf(items: GridItem[], columns: number, rows: number): Band {
  const band = emptyBand()
  const occupied = new Set<number>()
  const capacity = columns * rows
  for (const item of items) {
    const span = getGridItemSpan(item)
    for (let anchor = 0; anchor < capacity; anchor++) {
      if (occupied.has(anchor)) continue
      const cells = getFootprintIndices(anchor, span, columns, capacity)
      if (!cells || cells.some(cell => occupied.has(cell))) continue
      for (const cell of cells) occupied.add(cell)
      const row = Math.floor(anchor / columns)
      const col = anchor % columns
      band.tiles.push({ item, row, col })
      band.height = Math.max(band.height, row + span.rows)
      band.width = Math.max(band.width, col + span.cols)
      break
    }
    if (occupied.size === capacity) break
  }
  return band
}

// Give equally sized tiles short, balanced rows instead of an uninterrupted
// strip. With nine folders this produces blocks of 3+2 and 2+2 on a wide grid.
function halfWidth(items: GridItem[], width: number, rows: number) {
  const first = getGridItemSpan(items[0])
  const across = Math.floor(width / first.cols)
  const down = Math.floor(rows / first.rows)
  if (!across || !down || items.length >= across * down) return width
  if (
    items.some(item => {
      const span = getGridItemSpan(item)
      return span.cols !== first.cols || span.rows !== first.rows
    })
  )
    return width
  const lines = Math.min(
    down,
    Math.max(items.length >= 4 ? 2 : 1, Math.ceil(items.length / across))
  )
  return Math.ceil(items.length / lines) * first.cols
}

function splitBand(items: GridItem[], columns: number, rows: number): Band {
  if (!items.length || rows < 1) return emptyBand()
  const width = Math.floor((columns - 1) / 2)
  if (items.length === 1 || width < 1) return placeHalf(items, columns, rows)
  const sides: GridItem[][] = [[], []]
  const areas = [0, 0]
  for (const item of items.slice(0, width * rows * 2)) {
    const { cols, rows: height } = getGridItemSpan(item)
    if (cols > width || height > rows) continue
    const side = areas[0] <= areas[1] ? 0 : 1
    sides[side].push(item)
    areas[side] += cols * height
  }
  const [left, right] = sides.map(side =>
    side.length ? placeHalf(side, halfWidth(side, width, rows), rows) : emptyBand()
  )
  const tiles = [
    ...left.tiles.map(tile => ({ ...tile, col: width - left.width + tile.col })),
    ...right.tiles.map(tile => ({ ...tile, col: columns - width + tile.col })),
  ].sort((a, b) => a.row - b.row || a.col - b.col)
  // Keep visual order stable on subsequent runs, including mixed footprints.
  const byShape = new Map<string, GridItem[]>()
  const shape = (item: GridItem) => {
    const span = getGridItemSpan(item)
    return `${span.cols}x${span.rows}`
  }
  for (const item of items) {
    const key = shape(item)
    if (!byShape.has(key)) byShape.set(key, [])
    byShape.get(key)!.push(item)
  }
  for (const tile of tiles) tile.item = byShape.get(shape(tile.item))!.shift()!
  return { tiles, height: Math.max(left.height, right.height), width: columns }
}

function writeBand(slots: Array<string | null>, band: Band, columns: number, row: number) {
  for (const tile of band.tiles) slots[(row + tile.row) * columns + tile.col] = getId(tile.item)
}

function folderPages(folders: GridItem[], others: GridItem[], grid: Grid) {
  if (!folders.length)
    throw new Error(
      'No folders outside the Dock. Create groups before requesting a folder-only home page.'
    )
  const { columns, pageSize } = grid
  const rows = pageSize / columns
  const band = Number.isInteger(rows) ? splitBand(folders, columns, rows) : emptyBand()
  const home = Array<string | null>(pageSize).fill(null)
  writeBand(home, band, columns, Math.floor((rows - band.height) / 2))
  // If a separator would force folders onto another page, use the full width.
  const pages =
    band.tiles.length === folders.length
      ? home
      : normalizeOuterSlots([], folders, pageSize, columns, {
          fallbackOriginAnchorById: new Map(folders.map(item => [getId(item), 0])),
          spillStrategy: 'row-major-forward',
        })
  return others.length ? [...pages, ...smartSlots([others], grid)] : pages
}

export function zonedSlots(items: GridItem[], grid: Grid, foldersOnly: boolean) {
  const { columns, pageSize } = grid
  const rows = pageSize / columns
  const folders = items.filter(item => item.kind === 'folder')
  const icons = items.filter(item => item.kind !== 'folder')
  if (foldersOnly || (!icons.length && folders.length)) return folderPages(folders, icons, grid)
  if (!folders.length || columns < 3 || rows < 3 || !Number.isInteger(rows)) return undefined
  const top = splitBand(folders, columns, rows - 2)
  const bottom = splitBand(icons, columns, rows - 1 - top.height)
  if (!top.tiles.length || !bottom.tiles.length) return undefined
  const slots = Array<string | null>(pageSize).fill(null)
  const gap = Math.min(2, rows - top.height - bottom.height)
  const margin = Math.floor((rows - top.height - bottom.height - gap) / 2)
  writeBand(slots, top, columns, margin)
  writeBand(slots, bottom, columns, margin + top.height + gap)
  const placed = new Set(slots)
  const remaining = items.filter(item => !placed.has(getId(item)))
  if (!remaining.length) return slots
  const tail = [
    remaining.filter(item => item.kind === 'folder'),
    remaining.filter(item => item.kind !== 'folder'),
  ].filter(section => section.length)
  return [...slots, ...smartSlots(tail, grid)]
}
