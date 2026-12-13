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
import { createRunningAppReader, getRunningAppEntries } from './runningAppStatusService'
import { createRunningAppStateStore } from './runningAppStateStore'
import { createRunningAppMonitor } from './runningAppMonitor'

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

    const monitor = createRunningAppMonitor(createRunningAppReader(apps), store.applySnapshot)
    const visibility = () => (document.hidden ? monitor.hide() : monitor.show())
    const interact = () => monitor.interact()
    const current = getCurrentWindow()
    let disposed = false
    const stops: Array<() => void> = []
    const registrations = [
      current.listen(LAUNCHPAD_SHOWN_EVENT, monitor.show),
      current.listen('desktopgo://launchpad-restored', monitor.show),
      current.listen('desktopgo://launchpad-hidden', monitor.hide),
      current.listen<boolean>('desktopgo://running-app-change', event =>
        monitor.changed(event.payload)
      ),
    ].map(registration =>
      registration.then(stop => {
        if (disposed) stop()
        else stops.push(stop)
      })
    )
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('focus', visibility)
    window.addEventListener('pointerdown', interact, true)
    window.addEventListener('keydown', interact, true)
    window.addEventListener('wheel', interact, { passive: true })
    // A warmed, hidden launchpad can be shown before the initial scan returns.
    // Register the wake events before a hidden result can pause the monitor.
    void Promise.allSettled(registrations).then(() => {
      if (!disposed) visibility()
    })
    return () => {
      disposed = true
      monitor.dispose()
      stops.forEach(stop => stop())
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('focus', visibility)
      window.removeEventListener('pointerdown', interact, true)
      window.removeEventListener('keydown', interact, true)
      window.removeEventListener('wheel', interact)
    }
  }, [apps, store])

  return store
}
