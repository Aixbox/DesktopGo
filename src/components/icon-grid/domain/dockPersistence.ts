import { getId, type GridItem, type PersistedLayout } from '../model'
import { hydrateHotseatEntries } from './hotseatLayout'

/** A hidden Dock has no drop targets. Its items are ordinary visible grid items,
 * but their temporary cells and group membership must not be persisted. */
export function durableDock(layout: PersistedLayout | null | undefined, valid: string[]) {
  const pins = new Set(valid)
  const keys = (layout?.dockKeys ?? []).map(id => {
    const key = id?.replace(/^(desktop|customapp):/, '')
    return key && pins.delete(key) ? key : null
  })
  return { keys, entries: layout?.hotseatEntries }
}

export function forLayoutWrite(
  stored: ReturnType<typeof durableDock>,
  enabled: boolean,
  items: GridItem[],
  slots: PersistedLayout['slots'],
  dockKeys: PersistedLayout['dockKeys'],
  entries: PersistedLayout['hotseatEntries'],
  groups: PersistedLayout['scrollGroups'],
  pageSize: number
) {
  const ids = new Set(items.map(getId))
  const sparse = stored.keys.map(id => (id && ids.has(id) ? id : null))
  const pins = sparse.filter(Boolean)
  const unchanged = JSON.stringify(pins) === JSON.stringify(dockKeys.filter(Boolean))
  const keys = !enabled || unchanged ? sparse : dockKeys
  const hidden = new Set(keys.filter(Boolean))
  const cells = slots ?? []
  if (!hidden.size) return { keys, slots: cells, groups, entries }
  const outer = cells.map(id => (hidden.has(id) ? null : id))
  while (pageSize > 0 && outer.length >= pageSize && outer.slice(-pageSize).every(id => !id))
    outer.length -= pageSize
  return {
    keys,
    slots: outer,
    groups: groups?.map(g => ({ ...g, itemIds: g.itemIds.filter(id => !hidden.has(id)) })),
    entries: enabled ? entries : hydrateHotseatEntries(stored.entries, keys, ids),
  }
}
