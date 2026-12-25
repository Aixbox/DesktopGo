import {
  buildTopLevelOccupancy,
  canPlaceItemAtAnchorIndex,
  buildPersistedItemCoordinates,
} from '../../../icon-grid/domain/topLevelLayout'
import { compactEmptyPages } from '../../../icon-grid/domain/slots'
import { buildCanonicalPlacements } from '../../../icon-grid/domain/canonicalLayout'
import {
  getGridItemSpan,
  getId,
  type GridItem,
  type PersistedLayout,
  type WidgetItem,
} from '../../../icon-grid/model'
import {
  buildScrollGroupEntries,
  commitScrollGroupItemOrder,
  placeItemsInScrollGroup,
} from '../../../icon-grid/scroll/scrollGroupLayout'
import type { Refusal } from '../../contracts'
import type { Destination, WidgetChange } from './operations'

export class Blocked extends Error {
  reason: Refusal
  constructor(reason: Refusal) {
    super(reason)
    this.reason = reason
  }
}
export function ensure(ok: unknown, reason: Refusal = 'invalid'): asserts ok {
  if (!ok) throw new Blocked(reason)
}
export const pageId = (page: number) => `page:${page}`
export function coordinates(index: number, columns: number, size: number) {
  return {
    page: Math.floor(index / size) + 1,
    row: Math.floor((index % size) / columns) + 1,
    column: (index % columns) + 1,
  }
}

/** Actual sidebar rendering uses first-fit order, not the paged migration slots. */
export function sidebarPositions(layout: PersistedLayout, items: GridItem[]) {
  const byId = new Map(items.map(item => [getId(item), item]))
  const result = new Map<string, Destination>()
  for (const group of layout.scrollGroups ?? []) {
    const order = new Map(group.itemIds.map((id, i) => [id, i + 1]))
    for (const entry of buildScrollGroupEntries(group.itemIds, byId, layout.columns!)) {
      result.set(entry.id, {
        groupId: group.id,
        position: order.get(entry.id),
        row: entry.row + 1,
        column: entry.col + 1,
      })
    }
  }
  return result
}
export function setGroup(layout: PersistedLayout, id: string, destination?: Destination) {
  let groups = layout.scrollGroups!
  if (!destination) {
    groups = groups.map(g => ({ ...g, itemIds: g.itemIds.filter(key => key !== id) }))
  } else {
    const { groupId, position, page, row, column } = destination
    ensure(groupId && !page && !row && !column)
    ensure(
      groups.some(g => g.id === groupId),
      'missing'
    )
    groups = placeItemsInScrollGroup(groups, groupId, [id])
    const order = groups.find(g => g.id === groupId)!.itemIds.filter(key => key !== id)
    ensure(!position || position <= order.length + 1)
    order.splice(position ? position - 1 : order.length, 0, id)
    groups = commitScrollGroupItemOrder(groups, groupId, order)
  }
  layout.scrollGroups = groups
  layout.scrollGroupItemsExplicit = true
}

/** Exclude only the edited widget. Do not invoke evasion/reflow for an occupied target. */
export function place(
  change: WidgetChange,
  items: GridItem[],
  widget: WidgetItem,
  destination: Destination | undefined,
  visible: (id: string) => boolean
) {
  const {
    draft: layout,
    measurement: { columns, rows },
    mode,
  } = change.preview
  const size = columns * rows
  const slots = layout.slots!
  const id = getId(widget)
  const old = slots.indexOf(id)
  if (old >= 0) slots[old] = null
  const occupancy = buildTopLevelOccupancy(slots, items, columns, size)
  const span = getGridItemSpan(widget)
  const fits = (index: number) =>
    canPlaceItemAtAnchorIndex(slots, items, index, span, columns, size, occupancy)
  let length = slots.length
  while (length && !slots[length - 1]) length--
  const pages = Math.ceil(length / size)
  const oldPage = Math.floor(old / size)
  const emptiesPage = old >= 0 && !slots.slice(oldPage * size, (oldPage + 1) * size).some(Boolean)
  const end = (pages + 1) * size
  let anchor = old
  if (mode === 'paged') {
    if (destination) {
      const { page, row, column, position, groupId } = destination
      ensure(page && row && column && !position && !groupId)
      ensure(page <= pages + 1 && row <= rows && column <= columns)
      anchor = (page - 1) * size + (row - 1) * columns + column - 1
    }
    ensure(anchor >= 0)
    if (!fits(anchor) || (emptiesPage && Math.floor(anchor / size) > oldPage)) {
      change.blocked =
        (anchor % columns) + span.cols > columns ||
        Math.floor((anchor % size) / columns) + span.rows > rows
          ? 'out-of-bounds'
          : 'occupied'
      // Return only authorized alternatives, preferring the requested page. Never stage one implicitly.
      const start = Math.floor(anchor / size) * size
      for (let offset = 0; offset < end && change.alternatives.length < 3; offset++) {
        const index = (start + offset) % end
        const candidate = coordinates(index, columns, size)
        const container = pageId(candidate.page)
        if (emptiesPage && candidate.page > oldPage + 1) continue
        if (index !== old && visible(container) && fits(index)) {
          change.alternatives.push(candidate)
          if (!change.targetIds.includes(container)) change.targetIds.push(container)
        }
      }
      return
    }
  } else if (old < 0 || !fits(old)) {
    // Maintain a valid canonical projection even when the sidebar has its own order.
    anchor = 0
    while (anchor < end && !fits(anchor)) anchor++
    ensure(anchor < end, 'unavailable')
  }
  while (slots.length <= anchor) slots.push(null)
  slots[anchor] = id
}
export function finalizeGrid(layout: PersistedLayout, items: GridItem[]) {
  layout.slots = compactEmptyPages(layout.slots!, layout.pageSize!)
  layout.coordinates = buildPersistedItemCoordinates(
    layout.slots,
    items,
    layout.pageSize!,
    layout.columns!
  )
  layout.placements = buildCanonicalPlacements(layout)
  delete layout.checksum
}
