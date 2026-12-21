import { useEffect, useSyncExternalStore } from 'react'
import { listen } from '@tauri-apps/api/event'
import { LAUNCHPAD_SHOWN_EVENT } from '@/lib/windowPersistent'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { hiddenIcons, VISIBILITY_CHANGED } from '@/lib/hiddenIcons'
import { translate } from '@/lib/i18n'
import { useToast } from '../ui/toast'

export function useHiddenAccess(launchpad = false) {
  const state = useSyncExternalStore(hiddenIcons.subscribe, hiddenIcons.snapshot)
  const toast = useToast()
  useEffect(() => {
    if (state.failed) toast.error(translate('无法读取隐藏图标密码，请重试。'))
  }, [state.failed, toast])
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && hiddenIcons.snapshot().access) {
        if (document.querySelector('dialog[data-hidden-editor][open]')) return
        event.preventDefault()
        event.stopImmediatePropagation()
        hiddenIcons.lock()
      }
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [])
  useEffect(() => {
    const { lock, onBlur, passwordChanged } = hiddenIcons
    const visibility = () => {
      if (document.hidden) lock()
    }
    const stops = [listen('desktopgo://hidden-password-changed', passwordChanged)]
    if (launchpad) {
      const current = getCurrentWindow()
      stops.push(current.listen('desktopgo://launchpad-hidden', lock))
      stops.push(current.listen('desktopgo://launchpad-restored', lock))
      stops.push(current.listen(LAUNCHPAD_SHOWN_EVENT, lock))
    } else {
      void hiddenIcons.check()
    }
    window.addEventListener('pagehide', lock)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      lock()
      window.removeEventListener('pagehide', lock)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', visibility)
      stops.forEach(stop => void stop.then(dispose => dispose()).catch(() => {}))
    }
  }, [launchpad])
  return state
}

export function useVisibilityRefresh(refresh: () => Promise<void>, initial = false) {
  useEffect(() => {
    let active = true
    const update = () => {
      if (active) void refresh()
    }
    const stop = listen(VISIBILITY_CHANGED, update)
    // Subscribe before loading so a visibility change during the first read isn't lost.
    if (initial) void stop.then(update, update)
    return () => {
      active = false
      void stop.then(dispose => dispose()).catch(() => {})
    }
  }, [refresh, initial])
}
