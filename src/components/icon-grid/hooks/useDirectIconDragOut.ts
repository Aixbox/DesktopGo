import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useIconDragOut } from '../../icons/useIconDragOut'
import { useIconDragOutEnabled } from '../../icons/useIconDragOutEnabled'
import {
  getDragOutOrigin,
  outsideDragViewport,
  type DragOutOrigin,
} from '../domain/directIconDragOut'
import type { GridItem } from '../model'
import { captureIconDragOutPointer } from './dragPointerCapture'

type BoundaryNotice = Pick<DragOutOrigin, 'iconId' | 'token' | 'pointerId'>

export function useDirectIconDragOut(
  selectionMode: boolean,
  currentCandidate: () => DragOutOrigin | undefined,
  handoff: (pointerId: number) => void
) {
  const startDragOut = useIconDragOut()
  const enabled = useIconDragOutEnabled() && !selectionMode
  const ready = useRef(false)
  const watch = useRef<{ origin: DragOutOrigin; registered: boolean } | null>(null)
  const threshold = useRef<[number, number]>([4, 4])
  const cancelWatch = useCallback(() => {
    const previous = watch.current
    watch.current = null
    if (previous?.registered) cancelNativeWatch(previous.origin.token)
  }, [])
  const receiveBoundary = useEffectEvent((notice: BoundaryNotice) => {
    const origin = currentCandidate()
    if (
      !enabled ||
      !origin ||
      watch.current?.origin.token !== notice.token ||
      origin.token !== notice.token ||
      origin.pointerId !== notice.pointerId ||
      origin.iconId !== notice.iconId
    )
      return
    startDragOut(
      origin.iconId,
      () => {
        cancelWatch()
        handoff(origin.pointerId)
      },
      { x: origin.anchorX, y: origin.anchorY }
    )
  })
  useEffect(() => {
    if (!enabled) return
    let disposed = false
    let unlisten: (() => void) | undefined
    void listen<BoundaryNotice>('desktopgo://icon-drag-out-boundary', event =>
      receiveBoundary(event.payload)
    )
      .then(stop => {
        if (disposed) return stop()
        unlisten = stop
        ready.current = true
      })
      .catch(() => undefined)
    void invoke<[number, number]>('icon_drag_out_threshold')
      .then(value => {
        if (!disposed) threshold.current = value
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      ready.current = false
      unlisten?.()
      cancelWatch()
    }
  }, [cancelWatch, enabled])

  const observeMove = useEffectEvent((event: PointerEvent) => {
    const current = watch.current
    const limit = threshold.current
    if (!current || event.pointerId !== current.origin.pointerId) return
    if (event.buttons !== 1 || !enabled) return cancelWatch()
    if (currentCandidate()?.token !== current.origin.token) return
    if (
      !current.registered &&
      Math.abs(event.clientX - current.origin.x) <= limit[0] &&
      Math.abs(event.clientY - current.origin.y) <= limit[1]
    )
      return
    // Captured moves can cross the window before the native poll and its IPC
    // round trip. Hand off on that move while the button is still down.
    if (outsideDragViewport(event, window.innerWidth, window.innerHeight)) {
      event.preventDefault()
      receiveBoundary(current.origin)
      return
    }
    if (current.registered || !ready.current) return
    current.registered = true
    const { iconId, pointerId, token } = current.origin
    void invoke('register_icon_drag_out_watch', { iconId, pointerId, token })
      .then(() => {
        if (watch.current !== current) cancelNativeWatch(token)
      })
      .catch(() => {
        // The WebView can still report captured moves outside the window.
        if (watch.current === current) current.registered = false
      })
  })
  const observeEnd = useEffectEvent((event: PointerEvent) => {
    const origin = watch.current?.origin
    if (!origin || event.pointerId !== origin.pointerId) return
    cancelWatch()
    // If release beat the handoff it is too late to start OLE, but the user
    // did not drop on the grid either.
    if (
      currentCandidate()?.token === origin.token &&
      outsideDragViewport(event, window.innerWidth, window.innerHeight)
    ) {
      handoff(event.pointerId)
    }
  })
  useEffect(() => {
    const onMove = (event: PointerEvent) => observeMove(event)
    const onEnd = (event: PointerEvent) => observeEnd(event)
    window.addEventListener('pointermove', onMove, { capture: true, passive: false })
    window.addEventListener('pointerup', onEnd, true)
    window.addEventListener('pointercancel', onEnd, true)
    return () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onEnd, true)
      window.removeEventListener('pointercancel', onEnd, true)
    }
  }, [])

  const prepareDragOut = (
    item: GridItem | undefined,
    event: ReactPointerEvent<HTMLDivElement>,
    tile: Parameters<typeof getDragOutOrigin>[2]
  ) => {
    cancelWatch()
    const dragOutOrigin = enabled ? getDragOutOrigin(item, event, tile) : undefined
    if (dragOutOrigin) watch.current = { origin: dragOutOrigin, registered: false }
    const captureTarget = captureIconDragOutPointer(event, Boolean(dragOutOrigin))
    return { dragOutOrigin, captureTarget }
  }

  return { cancelWatch, prepareDragOut }
}

function cancelNativeWatch(token: string) {
  void invoke('cancel_icon_drag_out_watch', { token }).catch(() => undefined)
}
