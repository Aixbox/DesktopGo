import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { LAUNCHPAD_SHOWN_EVENT } from '@/lib/windowPersistent'
import type { DesktopIcon } from '@/types'
import { fetchRunningAppStates, getRunningAppEntries } from './runningAppStatusService'
import { createRunningAppStateStore } from './runningAppStateStore'

const VISIBLE_INTERVAL_MS = 1500
const HIDDEN_INTERVAL_MS = 5000
const EMPTY_STORE = createRunningAppStateStore()
export const RunningAppStatesContext = createContext(EMPTY_STORE)
const noState = () => undefined

export function useRunningAppState(id: string | undefined) {
  const store = useContext(RunningAppStatesContext)
  const subscribe = useCallback(
    (listener: () => void) => (id === undefined ? () => {} : store.subscribe(id, listener)),
    [store, id]
  )
  const getSnapshot = useCallback(() => (id === undefined ? undefined : store.get(id)), [store, id])
  return useSyncExternalStore(subscribe, getSnapshot, noState)
}

export function useRunningAppStates(icons: DesktopIcon[]) {
  const apps = useMemo(() => getRunningAppEntries(icons), [icons])
  const [store] = useState(createRunningAppStateStore)

  useEffect(() => {
    store.setApps(apps)
    if (!isTauri() || !navigator.userAgent.includes('Windows') || apps.length === 0) return

    let disposed = false
    let inFlight = false
    let refreshQueued = false
    let timer: number | undefined
    let unlisten: (() => void) | undefined

    async function refresh() {
      if (disposed) return
      if (inFlight) {
        refreshQueued = true
        return
      }
      window.clearTimeout(timer)
      inFlight = true
      let delay = HIDDEN_INTERVAL_MS
      try {
        if (!document.hidden) {
          const result = await fetchRunningAppStates(apps)
          if (!disposed && result !== null) {
            delay = VISIBLE_INTERVAL_MS
            store.applySnapshot(result)
          }
        }
      } catch {
        // Keep the last snapshot until the next successful refresh.
      } finally {
        inFlight = false
        if (!disposed) timer = window.setTimeout(refresh, refreshQueued ? 0 : delay)
        refreshQueued = false
      }
    }

    void getCurrentWindow()
      .listen(LAUNCHPAD_SHOWN_EVENT, refresh)
      .then(stop => {
        if (disposed) stop()
        else unlisten = stop
      })
      .catch(() => {
        // The timer and DOM events still refresh the indicators.
      })
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    void refresh()
    return () => {
      disposed = true
      unlisten?.()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [apps, store])

  return store
}
