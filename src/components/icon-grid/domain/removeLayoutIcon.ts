import type { PersistedItem, PersistedLayout } from '../model'
import { materializeLayoutFromCanonicalPlacements } from './canonicalLayout'

export function removeLayoutIcon(layout: PersistedLayout, iconId: string): PersistedLayout {
  const matches = (id: string) => id.replace(/^(desktop|customapp):/, '') === iconId
  const current = materializeLayoutFromCanonicalPlacements(layout)
  const hasIcon = current.items.some(item =>
    item.type === 'icon' ? matches(item.key) : item.type === 'folder' && item.children.some(matches)
  )
  if (!hasIcon) return layout
  const replacements = new Map<string, string | null>()
  const items = current.items.flatMap<PersistedItem>(item => {
    if (item.type === 'icon') return matches(item.key) ? [] : [item]
    if (item.type !== 'folder' || !item.children.some(matches)) return [item]
    const children = item.children.filter(id => !matches(id))
    if (children.length >= 2) return [{ ...item, children }]
    replacements.set(`folder:${item.id}`, children[0] ?? null)
    return children.map(key => ({ type: 'icon', key }))
  })

  const replaceId = (id: string): string | null => {
    if (matches(id)) return null
    return replacements.has(id) ? (replacements.get(id) ?? null) : id
  }
  const replaceCell = (id: string | null) => (id === null ? null : replaceId(id))
  const keepId = (id: string | null): id is string => id !== null

  return {
    ...current,
    items,
    slots: current.slots?.map(replaceCell) ?? null,
    dockKeys: current.dockKeys.map(replaceCell),
    hotseatEntries: current.hotseatEntries?.map(entry => {
      if (entry?.kind !== 'item') return entry
      const id = replaceId(entry.id)
      return id === null ? null : { ...entry, id }
    }),
    scrollGroups: current.scrollGroups?.map(group => ({
      ...group,
      itemIds: group.itemIds.map(replaceId).filter(keepId),
    })),
    placements: undefined,
    coordinates: undefined,
  }
}
