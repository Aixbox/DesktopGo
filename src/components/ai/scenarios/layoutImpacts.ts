import { createCanonicalLayoutSnapshot } from '../../icon-grid/domain/canonicalLayout'
import { hydrateHotseatEntries } from '../../icon-grid/domain/hotseatLayout'
import { validatePersistedLayout } from '../../icon-grid/domain/layoutValidation'
import type { PersistedItem, PersistedPlacement } from '../../icon-grid/model'
import { hydrateItems, serializeItems } from '../../icon-grid/services/layoutStore'
import type { LayoutDraft, PersistedLayout } from '../contracts'
import type { ActionDiff } from '../plans/index'
import { ensure } from '../plans/journal'
import { equal } from '../plans/layout'
import type { PreferenceImpact, PreferenceTopic } from '../preferences/index'

const normalize = (id: string) => id.replace(/^(desktop|customapp):/, '')
// Older widgets omit the span limits that hydration makes explicit.
export function normalizedWidget(item: Extract<PersistedItem, { type: 'widget' }>) {
  const [widget] = serializeItems(hydrateItems([], [item]))
  ensure(widget?.type === 'widget', 'invalid')
  return widget
}
type Item = {
  data: PersistedItem
  placement: PersistedPlacement
  group?: { id: string; rank: number }
  pinned?: number
}

/** Canonical placements include the measured page and cell, Dock slot, and each folder child's rank/cell. */
function indexLayout(layout: PersistedLayout | null, mode: LayoutDraft['mode']) {
  const items = new Map<string, Item>()
  const groups = new Map<
    string,
    { rank: number; group: NonNullable<PersistedLayout['scrollGroups']>[number] }
  >()
  if (!layout) return { items, groups, hotseat: [] }
  // Validation warnings are unresolved IDs. They cannot be assigned a safe topic.
  ensure(!validatePersistedLayout(layout).issues.length, 'invalid')
  ensure(mode === 'scroll' || !layout.scrollGroups?.length, 'conflict')
  const canonical = createCanonicalLayoutSnapshot(layout)
  const positions = new Map(canonical.placements!.map(p => [p.id, p]))
  function add(data: PersistedItem) {
    const key = data.type === 'icon' ? data.key : `${data.type}:${data.id}`
    const id = normalize(key),
      placement = positions.get(key)
    ensure(placement && !items.has(id), 'conflict')
    // Hydration makes the default tile size explicit on old folders.
    items.set(id, {
      data: data.type === 'widget' ? normalizedWidget(data) : { ...data, size: data.size ?? '1x1' },
      placement,
    })
  }
  for (const data of canonical.items) {
    add(data)
    if (data.type === 'folder') for (const key of data.children) add({ type: 'icon', key })
  }
  ensure(items.size === positions.size, 'conflict')
  canonical.scrollGroups?.forEach((group, rank) => {
    ensure(!groups.has(group.id) && !items.has(group.id), 'conflict')
    groups.set(group.id, { rank, group })
    group.itemIds.forEach((id, index) => {
      const item = items.get(normalize(id))
      ensure(item && !item.group, 'conflict')
      item.group = { id: group.id, rank: index }
    })
  })
  const hotseat =
    hydrateHotseatEntries(canonical.hotseatEntries, canonical.dockKeys, positions.keys()) ?? []
  hotseat.forEach((entry, rank) => {
    if (entry?.kind !== 'item') return
    const item = items.get(normalize(entry.id))
    ensure(item, 'conflict')
    item.pinned = rank
  })
  return { items, groups, hotseat }
}

type Pair = Pick<LayoutDraft, 'mode' | 'original' | 'draft'>
/** Use only the trusted W02 layout pair. Never infer a topic from action summaries or ID prefixes. */
export function layoutImpacts(action: ActionDiff, pair: Pair): PreferenceImpact[] {
  const { mode, original, draft } = pair
  ensure(mode === 'paged' || mode === 'scroll', 'invalid')
  ensure(action.capabilityId === 'scene.layout' && mode === action.before && draft, 'conflict')
  const before = indexLayout(original, mode),
    after = indexLayout(draft, mode)
  const allowed = new Set(action.targetIds)
  const topics = new Map<string, Set<PreferenceTopic>>()
  function touch(id: string, ...extra: PreferenceTopic[]) {
    ensure(allowed.has(id), 'protected')
    const set = topics.get(id) ?? new Set<PreferenceTopic>(['layout'])
    for (const topic of extra) set.add(topic)
    topics.set(id, set)
  }
  const container = `library:${mode}`
  // LayoutStore may hydrate legacy defaults (tile size, hotseat, coordinates).
  // A change of serialization alone is not a layout operation.
  if (
    !original ||
    original.columns !== draft.columns ||
    original.pageSize !== draft.pageSize ||
    original.geometryKey !== draft.geometryKey
  )
    touch(container)
  if (original?.folderProfileId !== draft.folderProfileId) touch(container, 'folders')
  if (!equal(before.hotseat, after.hotseat) || !equal(original?.dockKeys ?? [], draft.dockKeys))
    touch(container, 'dock')
  for (const id of new Set([...before.groups.keys(), ...after.groups.keys()])) {
    const left = before.groups.get(id),
      right = after.groups.get(id)
    if (!equal(left, right)) touch(id, 'grouping', 'sidebar')
  }
  for (const id of new Set([...before.items.keys(), ...after.items.keys()])) {
    const left = before.items.get(id),
      right = after.items.get(id)
    if (equal(left, right)) continue
    const movedGroup = !equal(left?.group, right?.group)
    const movedPin = left?.pinned !== right?.pinned
    for (const item of [left, right]) {
      if (!item) continue
      const { data, placement, group } = item
      const kind = data.type === 'widget' ? 'widgets' : data.type === 'folder' ? 'folders' : 'icons'
      touch(id, kind)
      if (movedPin || placement.container === 'dock') touch(id, 'dock')
      if (movedGroup && group) {
        touch(id, 'grouping', 'sidebar')
        touch(group.id, 'grouping', 'sidebar', kind)
      }
      if (typeof placement.container === 'object') {
        touch(id, 'grouping', 'folders')
        touch(placement.container.folderId, 'grouping', 'folders', 'icons')
      }
      if (data.type === 'folder' && !equal(left?.data, right?.data)) touch(id, 'grouping')
    }
  }
  if (topics.size) touch(container)
  return [...topics].map(([id, set]) => ({ id, topics: [...set] }))
}
