import { getGridItemSpan, getId, type GridItem, type PersistedLayout } from '../icon-grid/model'
import { compactEmptyPages } from '../icon-grid/domain/slots'
import {
  buildTopLevelOccupancy,
  getFootprintIndices,
  normalizeOuterSlots,
} from '../icon-grid/domain/topLevelLayout'

interface GridRun {
  page: number
  row: number
  column: number
  keys: string[]
}

export interface GridPlacement {
  runs: GridRun[]
  refs: ReadonlyMap<string, string>
}

function startOfRun(run: GridRun, columns: number, pageSize: number, lastPage: number) {
  const { page, row, column } = run
  const valid = [page, row, column].every(n => Number.isSafeInteger(n) && n >= 1)
  const offset = (row - 1) * columns + column - 1
  if (!valid || page > lastPage + 1 || column > columns || offset >= pageSize)
    throw new Error('Invalid page, row or column. Start at 1 and append at most one new page.')
  if (!run.keys.length) throw new Error('Each run needs at least one key')
  return (page - 1) * pageSize + offset
}

// Release all sources before painting any destination so swaps, including
// cross-page swaps, do not push unrelated tiles away from their anchors.
export function placeGridRuns(
  layout: PersistedLayout,
  outer: GridItem[],
  placement: GridPlacement
) {
  const { columns, pageSize, slots } = layout
  if (!columns || !pageSize || !slots) throw new Error('A measured paged layout is required')
  const { runs, refs } = placement
  const byKey = new Map(outer.map(item => [refs.get(getId(item)), item]))
  const keys = runs.flatMap(run => run.keys)
  if (!keys.length) throw new Error('Provide at least one grid key')
  const moving = new Set<string>()
  const duplicates = new Set<string>()
  for (const key of keys) {
    if (!byKey.has(key))
      throw new Error(`Unknown grid key ${key}. Use top-level keys from get_layout.`)
    if (moving.has(key)) duplicates.add(key)
    moving.add(key)
  }
  if (duplicates.size)
    throw new Error(
      `Duplicate grid keys: ${[...duplicates].join(', ')}. Place each key once across all runs, even if it spans multiple cells.`
    )
  const next = slots.map(id => (id && moving.has(refs.get(id)!) ? null : id))
  const { cells } = buildTopLevelOccupancy(next, outer, columns, pageSize)
  const lastPage = Math.max(1, Math.ceil(slots.length / pageSize))
  for (const run of runs) {
    let anchor = startOfRun(run, columns, pageSize, lastPage)
    let column = run.column
    for (const key of run.keys) {
      const item = byKey.get(key)!
      const span = getGridItemSpan(item)
      const footprint = getFootprintIndices(anchor, span, columns, pageSize)
      if (!footprint || column + span.cols - 1 > columns)
        throw new Error(`${key} does not fit page ${run.page}, row ${run.row}, column ${column}`)
      for (const index of footprint) {
        const blocker = cells[index]
        if (blocker) {
          const local = index % pageSize
          throw new Error(
            `${key} overlaps ${refs.get(blocker)} on page ${run.page}, row ${Math.floor(local / columns) + 1}, column ${(local % columns) + 1}. Move both in the same call or choose free cells.`
          )
        }
        cells[index] = getId(item)
      }
      next[anchor] = getId(item)
      anchor += span.cols
      column += span.cols
    }
  }
  // The launchpad removes empty pages on hydration. Report the same page numbers here.
  return compactEmptyPages(normalizeOuterSlots(next, outer, pageSize, columns), pageSize)
}
