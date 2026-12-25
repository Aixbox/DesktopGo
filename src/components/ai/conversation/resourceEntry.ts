import type { LibraryContext } from '../resources/library/context'
import type { LaunchpadGridViewMode } from '../../../types'
import { publicValue } from '../runtime/privacy'

export type ResourceChoice =
  | ({ kind: 'versions' } & LibraryContext)
  | {
      kind: 'versions'
      source: 'chat'
      layoutMode: LaunchpadGridViewMode
      containerId: string
      selectedIds: []
      versionRevision?: never
    }
  | {
      kind: 'resources'
      source: 'library' | 'chat'
      layoutMode: LaunchpadGridViewMode
      containerId: null
      selectedIds: string[]
      libraryVersion?: string
    }
const channel = 'desktopgo:resource-entry:v1'
// Transport is only a hint; the receiver rechecks the native catalog/version.
export function parseResourceEntry(x: ResourceChoice): ResourceChoice | null {
  if (
    !x ||
    x.source !== 'library' ||
    !['paged', 'scroll'].includes(x.layoutMode) ||
    !Array.isArray(x.selectedIds) ||
    !x.selectedIds.length ||
    new Set(x.selectedIds).size !== x.selectedIds.length ||
    x.selectedIds.some(id => typeof id !== 'string' || !id || !publicValue(id, []))
  )
    return null
  const common = {
    source: 'library' as const,
    layoutMode: x.layoutMode,
    selectedIds: [...x.selectedIds],
  }
  if (
    x.kind === 'versions' &&
    x.containerId === `library:${x.layoutMode}` &&
    x.selectedIds.length === 1 &&
    Number.isSafeInteger(x.versionRevision)
  )
    return {
      ...common,
      kind: x.kind,
      containerId: x.containerId,
      versionRevision: x.versionRevision,
    }
  if (
    x.kind === 'resources' &&
    x.containerId === null &&
    typeof x.libraryVersion === 'string' &&
    /^[a-f0-9]{64}$/.test(x.libraryVersion)
  )
    return { ...common, kind: x.kind, containerId: null, libraryVersion: x.libraryVersion }
  return null
}
export function listenResourceEntry(receive: (choice: ResourceChoice) => void) {
  const bus = new BroadcastChannel(channel),
    seen = new Set<string>()
  bus.onmessage = ({ data }) => {
    const entry = parseResourceEntry(data?.entry)
    if (!entry || typeof data.id !== 'string') return
    if (!seen.has(data.id)) {
      seen.add(data.id)
      receive(entry)
    }
    bus.postMessage({ received: data.id })
  }
  bus.postMessage({ ready: true })
  return () => bus.close()
}
export async function sendResourceEntry(entry: ResourceChoice, open: () => Promise<void>) {
  if (!parseResourceEntry(entry)) return false
  const bus = new BroadcastChannel(channel),
    id = crypto.randomUUID()
  try {
    await open()
    return await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), 10000)
      const send = () => bus.postMessage({ entry, id })
      bus.onmessage = ({ data }) => {
        if (data?.received === id) {
          clearTimeout(timer)
          resolve(true)
        } else if (data?.ready) send()
      }
      send()
    })
  } finally {
    bus.close()
  }
}
