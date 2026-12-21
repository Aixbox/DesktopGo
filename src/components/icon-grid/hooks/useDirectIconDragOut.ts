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
import type { DragOutResult } from '../../icons/iconDragOutGesture'
import { useIconDragOutEnabled } from '../../icons/useIconDragOutEnabled'
import {
  getDragOutOrigin,
  outsideDragViewport,
  type DragOutOrigin,
} from '../domain/directIconDragOut'
import type { GridItem } from '../model'
import type { PendingDrag } from '../state/types'
import { captureIconDragOutPointer } from './dragPointerCapture'

type BoundaryNotice = Pick<DragOutOrigin, 'iconId' | 'token' | 'pointerId'> & {
  action?: 'exit' | 'cancel' | { release: [number, number] }
}

interface Watch {
  origin: DragOutOrigin
  pending: PendingDrag
  captureTarget: HTMLElement
  registered: boolean
  phase: 'initial' | 'ole' | 'resumed'
  release?: [number, number]
}

function clientPoint([x, y]: [number, number]): [number, number] {
  const scale = window.devicePixelRatio || 1
  return [x / scale, y / scale]
}

export function useDirectIconDragOut(
  selectionMode: boolean,
  currentCandidate: () => DragOutOrigin | undefined,
  handoff: (pointerId: number, pending?: PendingDrag) => void,
  resume: (pending: PendingDrag, capture: HTMLElement, x: number, y: number) => boolean,
  finish: (pointerId: number, x: number, y: number) => void
) {
  const startDragOut = useIconDragOut()
  const enabled = useIconDragOutEnabled() && !selectionMode
  const listener = useRef<'pending' | 'ready' | 'failed'>('pending')
  const watch = useRef<Watch | null>(null)
  const threshold = useRef<[number, number]>([4, 4])
  const cancelWatch = useCallback(() => {
    const previous = watch.current
    watch.current = null
    if (previous?.registered) cancelNativeWatch(previous.origin.token)
  }, [])
  const register = useEffectEvent((current: Watch) => {
    if (current.registered || listener.current !== 'ready') return
    current.registered = true
    const { iconId, pointerId, token } = current.origin
    const resumed = current.phase === 'resumed'
    void invoke('register_icon_drag_out_watch', { iconId, pointerId, token, resumed })
      .then(() => {
        if (watch.current !== current) cancelNativeWatch(token)
      })
      .catch(() => {
        if (watch.current !== current) return
        current.registered = false
        // After OLE there may be no more DOM events at all.
        if (resumed) {
          cancelWatch()
          handoff(pointerId)
        }
      })
  })

  const endNativeDrag = useEffectEvent((session: Watch, result: DragOutResult) => {
    if (watch.current !== session) return
    watch.current = null
    if (!enabled || typeof result === 'string' || document.visibilityState === 'hidden') return
    if (!session.release && listener.current === 'failed') return
    const [x, y] = session.release ?? clientPoint(result.reentered)
    // A previous watch may still have a queued boundary notice or registration response.
    const origin = { ...session.origin, token: crypto.randomUUID() }
    const pending = { ...session.pending, dragOutOrigin: origin }
    if (!resume(pending, session.captureTarget, x, y)) return
    if (session.release) return finish(origin.pointerId, x, y)
    const next: Watch = { ...session, origin, pending, phase: 'resumed' }
    watch.current = next
    register(next)
  })

  const receiveBoundary = useEffectEvent((notice: BoundaryNotice) => {
    const current = watch.current
    const origin = currentCandidate()
    if (
      !enabled ||
      !origin ||
      current?.origin.token !== notice.token ||
      current.phase === 'ole' ||
      origin.token !== notice.token ||
      origin.pointerId !== notice.pointerId ||
      origin.iconId !== notice.iconId
    )
      return
    if (notice.action === 'cancel' || typeof notice.action === 'object') {
      if (current.phase !== 'resumed') return
      cancelWatch()
      if (notice.action === 'cancel') return handoff(origin.pointerId)
      return finish(origin.pointerId, ...clientPoint(notice.action.release))
    }
    const session: Watch = {
      ...current,
      pending: { ...current.pending },
      phase: 'ole',
      registered: false,
    }
    startDragOut(
      origin.iconId,
      () => {
        cancelWatch()
        watch.current = session
        handoff(origin.pointerId, session.pending)
      },
      { x: origin.anchorX, y: origin.anchorY },
      result => endNativeDrag(session, result)
    )
  })
  const stopResumedDrag = useEffectEvent(() => {
    const current = watch.current
    if (current?.phase !== 'resumed') return
    cancelWatch()
    handoff(current.origin.pointerId)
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
        listener.current = 'ready'
        if (watch.current?.phase === 'resumed') register(watch.current)
      })
      .catch(() => {
        if (disposed) return
        listener.current = 'failed'
        stopResumedDrag()
      })
    void invoke<[number, number]>('icon_drag_out_threshold')
      .then(value => {
        if (!disposed) threshold.current = value
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      listener.current = 'pending'
      unlisten?.()
      stopResumedDrag()
      cancelWatch()
    }
  }, [cancelWatch, enabled])

  const observeMove = useEffectEvent((event: PointerEvent) => {
    const current = watch.current
    const limit = threshold.current
    if (!current || current.phase === 'ole' || event.pointerId !== current.origin.pointerId) return
    if (current.phase === 'resumed' && event.buttons === 0) return
    if (event.buttons !== 1 || !enabled) {
      cancelWatch()
      if (current.phase === 'resumed') handoff(event.pointerId)
      return
    }
    if (currentCandidate()?.token !== current.origin.token) return
    if (
      current.phase === 'initial' &&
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
    register(current)
  })
  const observeEnd = useEffectEvent((event: PointerEvent, cancelled: boolean) => {
    const current = watch.current
    if (!current || event.pointerId !== current.origin.pointerId) return
    const outside = outsideDragViewport(event, window.innerWidth, window.innerHeight)
    if (current.phase === 'ole' && !cancelled && !outside) {
      // The DOM release can beat the IPC reply. Only a confirmed reentry may consume it.
      current.release = [event.clientX, event.clientY]
      return
    }
    cancelWatch()
    // If release beat the handoff it is too late to start OLE, but the user
    // did not drop on the grid either.
    if (currentCandidate()?.token === current.origin.token && outside) {
      handoff(event.pointerId)
    }
  })
  const observeDown = useEffectEvent((event: PointerEvent) => {
    const current = watch.current
    if (!current || current.phase === 'initial' || event.pointerId !== current.origin.pointerId)
      return
    cancelWatch()
    if (current.phase === 'resumed') handoff(event.pointerId)
  })
  useEffect(() => {
    const onMove = (event: PointerEvent) => observeMove(event)
    const onEnd = (event: PointerEvent) => observeEnd(event, false)
    const onCancel = (event: PointerEvent) => observeEnd(event, true)
    const onDown = (event: PointerEvent) => observeDown(event)
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointermove', onMove, { capture: true, passive: false })
    window.addEventListener('pointerup', onEnd, true)
    window.addEventListener('pointercancel', onCancel, true)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onEnd, true)
      window.removeEventListener('pointercancel', onCancel, true)
    }
  }, [])

  const prepareDragOut = (
    item: GridItem | undefined,
    event: ReactPointerEvent<HTMLDivElement>,
    tile: Parameters<typeof getDragOutOrigin>[2],
    pending: PendingDrag
  ) => {
    cancelWatch()
    const dragOutOrigin = enabled ? getDragOutOrigin(item, event, tile) : undefined
    const captureTarget = captureIconDragOutPointer(event, Boolean(dragOutOrigin))
    if (dragOutOrigin) {
      watch.current = {
        origin: dragOutOrigin,
        pending,
        captureTarget,
        registered: false,
        phase: 'initial',
      }
    }
    return { dragOutOrigin, captureTarget }
  }

  return { cancelWatch, prepareDragOut }
}

function cancelNativeWatch(token: string) {
  void invoke('cancel_icon_drag_out_watch', { token }).catch(() => undefined)
}
