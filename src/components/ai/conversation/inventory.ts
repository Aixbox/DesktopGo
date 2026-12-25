import type { DesktopIcon } from '../../../types'
import { HIDDEN_ENTRY, withHiddenEntry } from '../../../lib/hiddenIcons'
import { publicValue } from '../runtime/privacy'
import { ensure } from '../plans/journal'
import type { Inventory, Choice } from './scope'
import type { PersistedLayout } from '../contracts'

export type MountedLibrary = Pick<
  ReturnType<typeof import('../../../stores/iconStore').useIconStore.getState>,
  'icons' | 'loading' | 'error'
>
export type ProjectionRequest = { ids: string[] | null; excluded: string[]; hidden: boolean }
export type Projection = {
  identity: string
  items: { id: string; special: boolean; name?: string; application?: boolean }[]
}
const channel = 'desktopgo.assistant.inventory.v1'
export function pinnedIds(layout: PersistedLayout | null) {
  return [
    ...(layout?.dockKeys ?? []).filter((id): id is string => !!id),
    ...(layout?.hotseatEntries ?? []).flatMap(e => (e?.kind === 'item' ? [e.id] : [])),
  ].map(id => id.replace(/^(desktop|customapp):/, ''))
}
export function watchInventory(onChange: () => void) {
  const port = new BroadcastChannel(channel)
  port.onmessage = ({ data }) => {
    if (data?.changed === true) onChange()
  }
  return () => port.close()
}
export function projectionRequest(
  choice: Choice,
  layout: PersistedLayout | null,
  hidden: boolean
): ProjectionRequest {
  const excluded = [HIDDEN_ENTRY, ...pinnedIds(layout)]
  // Child metadata is never needed to move a folder as an opaque unit.
  for (const item of layout?.items ?? [])
    if (item.type === 'folder') excluded.push(...item.children)
  if (choice.kind === 'all') return { ids: null, excluded, hidden }
  ensure('selectedIds' in choice, 'denied')
  if (choice.kind === 'background' || choice.kind === 'group') {
    const group = layout?.scrollGroups?.find(g => g.id === choice.containerId)
    if (group) return { ids: [...group.itemIds], excluded, hidden }
    const start = Number(choice.containerId?.match(/^page-(\d+)$/)?.[1])
    const count = layout?.pageSize ?? 0
    ensure(Number.isInteger(start) && count > 0, 'missing')
    return {
      ids: (layout?.slots ?? [])
        .slice(start * count, (start + 1) * count)
        .filter((id): id is string => !!id),
      excluded,
      hidden,
    }
  }
  return { ids: [...choice.selectedIds], excluded, hidden }
}
export async function projectInventory(
  store: MountedLibrary,
  request: ProjectionRequest
): Promise<Projection> {
  ensure(!store.loading && !store.error && store.icons.length, 'unavailable')
  const entries = request.hidden
    ? withHiddenEntry(store.icons, '')
    : store.icons.filter(i => !i.hiddenEntry)
  ensure(new Set(entries.map(i => i.id)).size === entries.length, 'conflict')
  const visible = request.ids && new Set(request.ids),
    excluded = new Set(request.excluded)
  const items = entries.map(icon => {
    const { id } = icon
    ensure(id && !/[\\/\p{Cc}]/u.test(id) && publicValue(id, []), 'protected')
    const special = !!icon.hiddenEntry || icon.item_type === 'special'
    const reveal =
      !special && !excluded.has(id) && (!visible || visible.has(id)) && publicValue(icon.name, [])
    const application =
      !icon.launch_arguments &&
      (icon.item_type === 'executable' ||
        (icon.item_type === 'shortcut' && /\.exe$/i.test(icon.target_path)))
    return { id, special, ...(reveal ? { name: icon.name.slice(0, 100), application } : {}) }
  })
  // Only a single opaque local change token leaves main. Reject a same-name shortcut
  // retarget, changed arguments, or an incomplete/replaced mounted collection.
  const bytes = new TextEncoder().encode(
    JSON.stringify(
      entries.map(i => [
        i.id,
        i.name,
        i.item_type,
        i.path,
        i.target_path,
        i.launch_arguments,
        i.working_directory,
        i.shell_path,
        i.origin,
      ])
    )
  )
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return {
    items,
    identity: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''),
  }
}
export function listenInventory(
  get: () => MountedLibrary,
  subscribe?: (fn: (value: MountedLibrary, previous: MountedLibrary) => void) => () => void
) {
  const port = new BroadcastChannel(channel)
  let live = true
  const stop = subscribe?.((value, previous) => {
    if (
      live &&
      (value.icons !== previous.icons ||
        value.error !== previous.error ||
        value.loading !== previous.loading)
    )
      port.postMessage({ changed: true })
  })
  port.onmessage = async ({ data }) => {
    if (!live || !data?.request || typeof data.id !== 'string') return
    try {
      const before = get(),
        value = await projectInventory(before, data.request)
      const after = get()
      ensure(before.icons === after.icons && !after.error && !after.loading, 'conflict')
      if (live) port.postMessage({ id: data.id, value })
    } catch {
      if (live) port.postMessage({ id: data.id, error: true })
    }
  }
  return () => {
    live = false
    stop?.()
    port.close()
  }
}
export function requestInventory(request: ProjectionRequest) {
  return new Promise<Projection>((resolve, reject) => {
    const port = new BroadcastChannel(channel),
      id = crypto.randomUUID()
    const finish = (value?: Projection) => {
      clearTimeout(timer)
      port.close()
      if (value) resolve(value)
      else reject(new Error('unavailable'))
    }
    const timer = setTimeout(() => finish(), 3500)
    port.onmessage = ({ data }) => {
      if (data?.id === id) finish(data.value)
    }
    port.postMessage({ request, id })
  })
}
export function projectedInventory(
  value: Projection,
  layout: PersistedLayout | null,
  mode: Inventory['mode']
): Inventory {
  const ids = new Set(value.items.map(i => i.id))
  ensure(value.identity && ids.size === value.items.length, 'conflict')
  for (const item of layout?.items ?? []) {
    const keys = item.type === 'icon' ? [item.key] : item.type === 'folder' ? item.children : []
    ensure(
      keys.every(key => ids.has(key.replace(/^(desktop|customapp):/, ''))),
      'conflict'
    )
  }
  const icons: DesktopIcon[] = value.items.map(i => ({
    id: i.id,
    name: i.name ?? '',
    item_type: i.special ? 'special' : i.application ? 'executable' : 'file',
    hiddenEntry: i.id === HIDDEN_ENTRY,
    path: '',
    target_path: '',
    icon_base64: '',
    origin: 'import',
  }))
  return { mode, icons, layout, identity: value.identity }
}
