import { useEffect, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { LAUNCHPAD_SHOWN_EVENT } from '@/lib/windowPersistent'

export function useAiWindowOpen() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const main = getCurrentWindow()
    let disposed = false
    let revision = 0
    const update = (next: boolean) => {
      revision++
      if (!disposed) setOpen(next)
    }
    // The AI window can outlive a launchpad rebuild or open from Settings
    // while the launchpad is suspended. A later window event wins over a lookup.
    const sync = async () => {
      if (disposed) return
      const request = ++revision
      try {
        const chat = await WebviewWindow.getByLabel('ai')
        if (request === revision) update(Boolean(chat))
      } catch (error) {
        console.error('Failed to check AI window:', error)
      }
    }
    const listeners = [
      main.listen('desktopgo:ai-opened', () => update(true)),
      main.listen('desktopgo:ai-closed', () => update(false)),
      main.listen(LAUNCHPAD_SHOWN_EVENT, sync),
    ]
    void Promise.allSettled(listeners).then(sync)
    return () => {
      disposed = true
      for (const listener of listeners) void listener.then(dispose => dispose())
    }
  }, [])
  return open
}
