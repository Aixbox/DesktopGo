import { useSyncExternalStore } from 'react'
import { getSetting, onSettingChange } from '@/lib/settingsStore'

// The grid and all icon menus share one native listener per WebView. Until a
// valid setting arrives, leave the ordinary swipe and long-press gestures alone.
const listeners = new Set<() => void>()
let enabled = false
let disconnect: (() => void) | undefined

function connect() {
  let disposed = false
  let changed = false
  let stop: (() => void) | undefined
  const publish = (next: boolean) => {
    if (disposed || enabled === next) return
    enabled = next
    listeners.forEach(notify => notify())
  }
  void onSettingChange('moveDroppedFiles', value => {
    changed = true
    publish(value)
  })
    .then(async unlisten => {
      if (disposed) return unlisten()
      stop = unlisten
      const initial = await getSetting('moveDroppedFiles')
      if (!changed) publish(initial)
    })
    .catch(() => {
      if (!changed) publish(false)
    })
  return () => {
    disposed = true
    stop?.()
    enabled = false
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  disconnect ??= connect()
  return () => {
    listeners.delete(notify)
    if (!listeners.size) {
      disconnect?.()
      disconnect = undefined
    }
  }
}

const snapshot = () => enabled

export function useIconDragOutEnabled() {
  return useSyncExternalStore(subscribe, snapshot, () => false)
}
