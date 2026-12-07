import { useCallback, useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import {
  DESKTOP_TILE_CHANGED_EVENT,
  getDesktopTileEnabled,
  setDesktopTileEnabled,
} from './desktopTile'

export function useDesktopTileMode() {
  const [desktopTileEnabled, setEnabled] = useState(false)
  const [desktopTileBusy, setBusy] = useState(false)
  const inFlight = useRef(false)
  const revision = useRef(0)
  const mounted = useRef(false)

  const refreshDesktopTile = useCallback(async () => {
    const request = ++revision.current
    const enabled = await getDesktopTileEnabled()
    if (mounted.current && request === revision.current) setEnabled(enabled)
  }, [])

  useEffect(() => {
    mounted.current = true
    let disposed = false
    let unlisten: (() => void) | undefined
    const refresh = () => {
      void refreshDesktopTile().catch(error =>
        console.error('Failed to read desktop tile mode:', error)
      )
    }
    void listen<boolean>(DESKTOP_TILE_CHANGED_EVENT, event => {
      if (disposed || typeof event.payload !== 'boolean') return
      revision.current += 1
      setEnabled(event.payload)
    })
      .then(detach => {
        if (disposed) return detach()
        unlisten = detach
        refresh()
      })
      .catch(error => {
        console.error('Failed to listen for desktop tile changes:', error)
        if (!disposed) refresh()
      })
    window.addEventListener('focus', refresh)
    return () => {
      disposed = true
      mounted.current = false
      revision.current += 1
      unlisten?.()
      window.removeEventListener('focus', refresh)
    }
  }, [refreshDesktopTile])

  const setDesktopTileMode = useCallback(
    async (enabled: boolean) => {
      if (inFlight.current) return
      inFlight.current = true
      setBusy(true)
      const request = ++revision.current
      try {
        const actual = await setDesktopTileEnabled(enabled)
        if (mounted.current && request === revision.current) setEnabled(actual)
      } catch (error) {
        await refreshDesktopTile().catch(refreshError =>
          console.error('Failed to read desktop tile mode after failure:', refreshError)
        )
        throw error
      } finally {
        inFlight.current = false
        if (mounted.current) setBusy(false)
      }
    },
    [refreshDesktopTile]
  )

  return { desktopTileEnabled, desktopTileBusy, setDesktopTileMode }
}
