import { useEffect, useRef, type KeyboardEvent } from 'react'
import { setShortcutRecording, type ShortcutKey } from '@/lib/launchpadShortcut'
import { buildShortcutFromKeyDown } from './shortcut'

// Match the Windows recognizer: short presses, measured release to release.
const MAX_PRESS_MS = 300
const DOUBLE_TAP_MS = 400

interface CaptureOptions {
  shortcutKey: ShortcutKey
  recording: boolean
  cancelOnModifiedEscape?: boolean
  capture: (shortcut: string) => void
  cancel: () => void
  error: (message: string) => void
}

export function useShortcutCapture({
  shortcutKey,
  recording,
  cancelOnModifiedEscape,
  capture,
  cancel,
  error,
}: CaptureOptions) {
  const down = useRef<number | null>(null)
  const lastRelease = useRef<number | null>(null)
  const windows = globalThis.navigator?.userAgent.includes('Windows')
  const doubleCtrl = windows && shortcutKey === 'searchShortcut'

  useEffect(() => {
    if (!recording || !windows) return
    // Don't open search while re-recording an already active double Ctrl.
    void setShortcutRecording(true).catch(console.error)
    return () => {
      down.current = null
      lastRelease.current = null
      void setShortcutRecording(false).catch(console.error)
    }
  }, [recording, shortcutKey, windows])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!recording || (event.key === 'Tab' && !event.ctrlKey && !event.altKey)) return
    event.preventDefault()
    event.stopPropagation()
    const modified = event.shiftKey || event.altKey || event.metaKey
    if (
      doubleCtrl &&
      event.key === 'Control' &&
      !modified &&
      !event.repeat &&
      down.current === null
    ) {
      down.current = event.timeStamp
      return
    }
    down.current = null
    lastRelease.current = null
    if (event.repeat || ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return
    if (event.key === 'Escape' && (cancelOnModifiedEscape || (!event.ctrlKey && !modified))) {
      cancel()
      return
    }
    const result = buildShortcutFromKeyDown(event)
    if (result.shortcut) capture(result.shortcut)
    else if (result.error) error(result.error)
  }

  const onKeyUp = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!recording || !doubleCtrl) return
    const start = down.current
    const last = lastRelease.current
    down.current = null
    lastRelease.current = null
    if (
      event.key !== 'Control' ||
      event.ctrlKey ||
      start === null ||
      event.timeStamp - start > MAX_PRESS_MS
    )
      return
    if (last !== null && event.timeStamp - last <= DOUBLE_TAP_MS) capture('Ctrl+Ctrl')
    else lastRelease.current = event.timeStamp
  }

  return { onKeyDown, onKeyUp, doubleCtrl }
}
