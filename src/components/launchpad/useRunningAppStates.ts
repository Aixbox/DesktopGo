import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { LAUNCHPAD_SHOWN_EVENT } from '@/lib/windowPersistent'
import type { DesktopIcon } from '@/types'
import {
  fetchRunningAppStates,
  getRunningAppEntries,
  type RunningAppState,
} from './runningAppStatusService'

const VISIBLE_INTERVAL_MS = 1500
const HIDDEN_INTERVAL_MS = 5000
const EMPTY_STATES: ReadonlyMap<string, RunningAppState> = new Map()
export const RunningAppStatesContext = createContext(EMPTY_STATES)

export function useRunningAppState(id: string) {
  return useContext(RunningAppStatesContext).get(id)
}

export function useRunningAppStates(icons: DesktopIcon[]) {
  const apps = useMemo(() => getRunningAppEntries(icons), [icons])
  const [status, setStatus] = useState({ apps, states: EMPTY_STATES })

  useEffect(() => {
    if (!isTauri() || !navigator.userAgent.includes('Windows') || apps.length === 0) return

    let disposed = false
    let inFlight = false
    let timer: number | undefined
    let unlisten: (() => void) | undefined

    async function refresh() {
      if (disposed || inFlight) return
      window.clearTimeout(timer)
      inFlight = true
      let delay = HIDDEN_INTERVAL_MS
      try {
        if (!document.hidden) {
          const result = await fetchRunningAppStates(apps)
          if (!disposed && result !== null) {
            const entries = Object.entries(result)
            delay = VISIBLE_INTERVAL_MS
            setStatus(previous =>
              previous.apps === apps &&
              previous.states.size === entries.length &&
              entries.every(([id, state]) => previous.states.get(id) === state)
                ? previous
                : { apps, states: new Map(entries) }
            )
          }
        }
      } catch {
        // Keep the last snapshot until the next successful refresh.
      } finally {
        inFlight = false
        if (!disposed) timer = window.setTimeout(refresh, delay)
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
  }, [apps])

  return status.apps === apps ? status.states : EMPTY_STATES
}
