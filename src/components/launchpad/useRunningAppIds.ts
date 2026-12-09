import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { LAUNCHPAD_SHOWN_EVENT } from '@/lib/windowPersistent'
import type { DesktopIcon } from '@/types'
import { fetchRunningAppIds, getRunningAppEntries } from './runningAppStatusService'

const VISIBLE_INTERVAL_MS = 1500
const HIDDEN_INTERVAL_MS = 5000
const EMPTY_IDS: ReadonlySet<string> = new Set()
export const RunningAppIdsContext = createContext(EMPTY_IDS)

export function useIsAppRunning(id: string) {
  return useContext(RunningAppIdsContext).has(id)
}

export function useRunningAppIds(icons: DesktopIcon[]) {
  const apps = useMemo(() => getRunningAppEntries(icons), [icons])
  const [status, setStatus] = useState({ apps, ids: EMPTY_IDS })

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
          const ids = await fetchRunningAppIds(apps)
          if (!disposed && ids !== null) {
            delay = VISIBLE_INTERVAL_MS
            setStatus(previous =>
              previous.apps === apps &&
              previous.ids.size === ids.length &&
              ids.every(id => previous.ids.has(id))
                ? previous
                : { apps, ids: new Set(ids) }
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

  return status.apps === apps ? status.ids : EMPTY_IDS
}
