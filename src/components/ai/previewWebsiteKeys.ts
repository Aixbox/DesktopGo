import type { PersistedLayout } from '../icon-grid/model'

// A website gets its real icon ID only on apply, after it may have been moved
// between a folder, the grid and the dock. Preserve the edited positions.
export function replacePreviewWebsiteKeys(
  layout: PersistedLayout,
  ids: Map<string, string>
): PersistedLayout {
  if (!ids.size) return layout
  const replace = (key: string) => ids.get(key) ?? key
  const cell = (key: string | null) => (key === null ? null : replace(key))
  return {
    ...layout,
    items: layout.items.map(item => {
      if (item.type === 'icon') return { ...item, key: replace(item.key) }
      if (item.type === 'folder') return { ...item, children: item.children.map(replace) }
      return item
    }),
    slots: layout.slots?.map(cell) ?? null,
    dockKeys: layout.dockKeys.map(cell),
    hotseatEntries: layout.hotseatEntries?.map(entry =>
      entry?.kind === 'item' ? { ...entry, id: replace(entry.id) } : entry
    ),
    coordinates: layout.coordinates?.map(entry => ({ ...entry, id: replace(entry.id) })),
    scrollGroups: layout.scrollGroups?.map(group => ({
      ...group,
      itemIds: group.itemIds.map(replace),
    })),
    placements: undefined,
  }
}
