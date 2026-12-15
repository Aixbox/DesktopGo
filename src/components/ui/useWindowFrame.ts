import { useCallback, useEffect, useState, type MouseEvent, type PointerEvent } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'

function isInteractive(target: EventTarget | null) {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  return Boolean(
    element?.closest(
      'button, a, input, textarea, select, [role="button"], [data-no-window-drag="true"]'
    )
  )
}

export function useWindowFrame() {
  const [isMaximized, setIsMaximized] = useState(false)
  const sync = useCallback(() => {
    void getCurrentWindow()
      .isMaximized()
      .then(setIsMaximized)
      .catch(error => console.error('Failed to read window state:', error))
  }, [])

  useEffect(() => {
    let disposed = false
    const subscription = getCurrentWindow().onResized(sync)
    void subscription.then(() => {
      if (!disposed) sync()
    })
    return () => {
      disposed = true
      void subscription.then(unlisten => unlisten())
    }
  }, [sync])

  const toggleMaximize = () => {
    void getCurrentWindow()
      .toggleMaximize()
      .then(sync)
      .catch(error => console.error('Failed to toggle window size:', error))
  }

  return {
    isMaximized,
    toggleMaximize,
    minimize: () => {
      void getCurrentWindow()
        .minimize()
        .catch(error => console.error('Failed to minimize window:', error))
    },
    close: () => {
      void getCurrentWindow()
        .close()
        .catch(error => console.error('Failed to close window:', error))
    },
    dragRegion: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        if (event.button !== 0 || isInteractive(event.target)) return
        void getCurrentWindow()
          .startDragging()
          .catch(error => console.error('Failed to start window drag:', error))
      },
      onDoubleClick(event: MouseEvent<HTMLElement>) {
        if (!isInteractive(event.target)) toggleMaximize()
      },
    },
  }
}

export type WindowFrame = ReturnType<typeof useWindowFrame>
