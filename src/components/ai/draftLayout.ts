import type { AiGroup } from '../../lib/aiOrganize'
import type { AiWebsiteAddition } from '../../lib/aiOrganizeSessions'
import { getId, type GridItem, type PersistedLayout, type IconItem } from '../icon-grid/model'
import { normalizeDockKeys } from '../icon-grid/domain/dock'
import { reconcileHotseatEntries } from '../icon-grid/domain/hotseatLayout'
import { validatePersistedLayout } from '../icon-grid/domain/layoutValidation'
import { buildPersistedLayout, hydrateItems } from '../icon-grid/services/layoutStore'
import { draftPositions } from './draftPositions'
import type { GridPlacement } from './gridPlacement'
import type { Arrangement } from './smartLayout'
import { folderOf, groupDraftItems, mergeFolders } from './draftFolders'
import type { OrganizeSnapshot } from './organizePlan'
import { placeAiWebsiteIcon } from './aiWebsitePlacement'

export interface LayoutDraft {
  layout: PersistedLayout
  websites: AiWebsiteAddition[]
  version: string
  sourcePreview?: { id: string; revision: number }
}

export interface DraftChange {
  keys?: string[]
  folder?: string
  moveFolder?: string
  name?: string
  size?: AiGroup['folder_size']
  page?: number
  position?: number
  destination?: 'folder' | 'grid' | 'dock'
  groups?: AiGroup[]
  compact?: boolean
  arrange?: Arrangement
  placement?: GridPlacement
  mergeFrom?: string[]
  website?: AiWebsiteAddition
}

export function draftGroups(layout: PersistedLayout): AiGroup[] {
  return layout.items.flatMap(item =>
    item.type === 'folder'
      ? [{ folder_name: item.name, folder_size: item.size, icon_keys: item.children }]
      : []
  )
}

export function checkDraft(layout: PersistedLayout, keys: string[]) {
  const validation = validatePersistedLayout(layout)
  if (!validation.valid)
    throw new Error(
      validation.issues.find(item => item.severity === 'error')?.message ?? 'Invalid draft'
    )
  const remaining = new Set(keys)
  for (const item of layout.items) {
    const ids = item.type === 'icon' ? [item.key] : item.type === 'folder' ? item.children : []
    for (const id of ids)
      if (!remaining.delete(id)) throw new Error(`Unknown or duplicate icon: ${id}`)
  }
  if (remaining.size) throw new Error('布局或图标已变更，请重新获取图标并预览。')
}

// Only IDs and display names are needed for the shared layout algorithms. Never
// copy file paths, image data or launch arguments into an agent checkpoint.
function layoutKeys(layout: PersistedLayout) {
  return layout.items.flatMap(item =>
    item.type === 'folder' ? item.children : item.type === 'icon' ? [item.key] : []
  )
}

export function draftItems(layout: PersistedLayout) {
  const icons = layoutKeys(layout).map(id => ({
    id,
    name: id,
    path: '',
    target_path: '',
    icon_base64: '',
    item_type: 'shortcut' as const,
    origin: 'new' as const,
  }))
  return hydrateItems(icons, layout.items)
}

export function initialLayout(snapshot: OrganizeSnapshot): PersistedLayout {
  return (
    snapshot.layout ?? {
      items: snapshot.icons.map(icon => ({ type: 'icon', key: icon.key })),
      slots: [],
      dockKeys: snapshot.dock,
    }
  )
}

function takeIcons(items: GridItem[], keys: string[]) {
  const byKey = new Map<string, IconItem>()
  const remaining = items.flatMap<GridItem>(item => {
    if (item.kind === 'widget') return [item]
    if (item.kind === 'icon') {
      if (!keys.includes(item.key)) return [item]
      byKey.set(item.key, item)
      return []
    }
    const children = item.children.filter(child => {
      if (!keys.includes(child.key)) return true
      byKey.set(child.key, child)
      return false
    })
    return children.length < 2 ? children : [{ ...item, children }]
  })
  if (keys.length === 0 || byKey.size !== keys.length)
    throw new Error('Expected distinct existing icon keys')
  return { remaining, taken: keys.map(key => byKey.get(key)!) }
}

function editItems(items: GridItem[], change: DraftChange) {
  const folder = change.folder ? folderOf(items, change.folder) : undefined
  if (change.destination === 'folder' && !folder) throw new Error('Specify the target folder')
  if (change.destination === 'folder' && folder) {
    const keys = change.keys ?? []
    const { remaining, taken } = takeIcons(
      items.flatMap<GridItem>(item => (item === folder ? folder.children : [item])),
      keys
    )
    const children = folder.children.filter(child => !keys.includes(child.key))
    const retained = new Set(children.map(child => child.key))
    children.splice((change.position ?? children.length + 1) - 1, 0, ...taken)
    return [...remaining.filter(item => !retained.has(getId(item))), { ...folder, children }]
  }
  if (change.destination) {
    const { remaining, taken } = takeIcons(items, change.keys ?? [])
    return [...remaining, ...taken]
  }
  if (!folder) throw new Error('Specify a folder')
  if (change.mergeFrom) return mergeFolders(items, folder, change.mergeFrom)
  if (change.keys) {
    if (change.keys.length < 2) throw new Error('A folder needs at least two icons')
    const { remaining, taken } = takeIcons(
      items.flatMap<GridItem>(item => (item === folder ? folder.children : [item])),
      change.keys
    )
    return [...remaining, { ...folder, children: taken }]
  }
  if (change.name !== undefined) {
    const name = change.name.trim()
    if (!name || name.length > 80) throw new Error('Invalid folder name')
    return items.map(item => (item === folder ? { ...folder, name } : item))
  }
  if (change.size)
    return items.map(item => (item === folder ? { ...folder, size: change.size! } : item))
  return items.flatMap<GridItem>(item => (item === folder ? folder.children : [item]))
}

function addWebsite(
  original: GridItem[],
  dock: string[],
  addition: AiWebsiteAddition,
  id: string,
  existing: boolean
) {
  const extracted = existing ? takeIcons(original, [id]) : null
  const icon: IconItem = extracted?.taken[0] ?? {
    kind: 'icon',
    key: id,
    icon: {
      id,
      name: addition.display_name,
      path: '',
      target_path: '',
      icon_base64: '',
      origin: 'new',
      item_type: 'website',
    },
  }
  const placed = placeAiWebsiteIcon(extracted?.remaining ?? original, dock, icon, addition)
  if (addition.placement === 'folder' && placed.resolvedPlacement !== 'folder')
    throw new Error('Unknown target folder')
  return placed
}

function changeItems(snapshot: OrganizeSnapshot, base: PersistedLayout, change: DraftChange) {
  const original = draftItems(base)
  const dockKeys = normalizeDockKeys(base.dockKeys, original.map(getId))
  if (change.groups)
    return {
      items: groupDraftItems(original, change.groups, snapshot.icons, change.arrange, base.columns),
      dockKeys,
    }
  if (change.compact || change.arrange || change.placement || change.moveFolder !== undefined)
    return { items: original, dockKeys }
  if (change.website) {
    const id = change.keys![0]
    return addWebsite(
      original,
      dockKeys,
      change.website,
      id,
      snapshot.icons.some(icon => icon.key === id)
    )
  }
  const items = editItems(original, change)
  // Preserve folder order for repeated edits from the same conversation card.
  if (change.folder && (change.keys || change.destination === 'folder')) {
    const order = new Map(original.map((item, index) => [getId(item), index]))
    items.sort(
      (a, b) => (order.get(getId(a)) ?? original.length) - (order.get(getId(b)) ?? original.length)
    )
  }
  return { items, dockKeys }
}

export function changeLayout(snapshot: OrganizeSnapshot, change: DraftChange): PersistedLayout {
  const base = initialLayout(snapshot)
  if (
    change.position !== undefined &&
    (!Number.isSafeInteger(change.position) || change.position < 1)
  )
    throw new Error('Position starts at 1')
  const { items, dockKeys } = changeItems(snapshot, base, change)
  if (change.moveFolder !== undefined)
    change = { ...change, destination: 'grid', keys: [getId(folderOf(items, change.moveFolder))] }
  let dock = normalizeDockKeys(dockKeys, items.map(getId))
  if (change.destination === 'dock' || change.destination === 'grid') {
    const keys = change.keys ?? []
    dock = dock.filter(id => !keys.includes(id))
    if (change.destination === 'dock')
      dock.splice((change.position ?? dock.length + 1) - 1, 0, ...keys)
  }
  const outer = items.filter(item => !dock.includes(getId(item)))
  const { slots, grids, columns, pageSize } = draftPositions(
    base,
    outer,
    change,
    snapshot.scope === 'scroll'
  )
  const layout = buildPersistedLayout(
    items,
    slots,
    dock,
    pageSize,
    columns,
    base.geometryKey,
    grids,
    base.folderProfileId,
    reconcileHotseatEntries(base.hotseatEntries, dock)
  )
  if (grids) layout.scrollGroupItemsExplicit = true
  const keys = snapshot.icons.map(icon => icon.key)
  if (change.website && change.keys && !keys.includes(change.keys[0])) keys.push(change.keys[0])
  checkDraft(layout, keys)
  return layout
}

function cardSnapshot(layout: PersistedLayout): OrganizeSnapshot {
  return {
    scope: layout.scrollGroups ? 'scroll' : 'paged',
    layout,
    dock: layout.dockKeys,
    icons: layoutKeys(layout).map(key => ({
      key,
      name: key,
      target_leaf: '',
      item_type: 'shortcut',
    })),
    version: '',
  }
}

export function compactCardLayout(layout: PersistedLayout) {
  return changeLayout(cardSnapshot(layout), { compact: true })
}

export function arrangeCardLayout(
  layout: PersistedLayout,
  frequent: string[],
  style?: Arrangement['style']
) {
  return changeLayout(cardSnapshot(layout), { arrange: { frequent, style } })
}

// Match stable card IDs so unrelated slots, Dock and grids survive focused edits.
export function editCardLayout(
  layout: PersistedLayout,
  previous: Array<{ id: string }>,
  next: Array<{ id: string; folderName: string; iconKeys: string[] }>
) {
  const source = cardSnapshot(layout)
  let edited = layout
  const folders = layout.items.filter(item => item.type === 'folder')
  previous.forEach((group, index) => {
    const folder = folders[index]
    if (!folder) return
    const target = next.find(item => item.id === group.id)
    const snapshot = { ...source, layout: edited, dock: edited.dockKeys }
    const ref = `folder:${folder.id}`
    if (!target || target.iconKeys.length < 2) edited = changeLayout(snapshot, { folder: ref })
    else if (target.folderName.trim() && target.folderName.trim() !== folder.name)
      edited = changeLayout(snapshot, { folder: ref, name: target.folderName })
    else if (folder.children.length !== target.iconKeys.length)
      edited = changeLayout(snapshot, { folder: ref, keys: target.iconKeys })
  })
  return edited
}
