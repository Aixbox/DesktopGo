import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getSetting, onSettingChange } from '@/lib/settingsStore'
import { useIconDragOut } from '../../icons/useIconDragOut'
import { getDragOutOrigin, type DragOutOrigin } from '../domain/directIconDragOut'
import type { DragContext, GridItem } from '../model'
import { captureIconDragOutPointer } from './dragPointerCapture'

type BoundaryNotice = Pick<DragOutOrigin, 'iconId' | 'token' | 'pointerId'>

export function useDirectIconDragOut(
  selectionMode: boolean,
  currentCandidate: () => DragOutOrigin | undefined,
  handoff: (pointerId: number) => void
) {
  const startDragOut = useIconDragOut()
  const enabled = useRef(false)
  const ready = useRef(false)
  const watch = useRef<{ origin: DragOutOrigin; registered: boolean } | null>(null)
  const threshold = useRef<[number, number] | null>(null)
  const cancelWatch = useCallback(() => {
    const previous = watch.current
    watch.current = null
    if (previous?.registered) cancelNativeWatch(previous.origin.token)
  }, [])
  const receiveBoundary = useEffectEvent((notice: BoundaryNotice) => {
    const origin = currentCandidate()
    if (
      !enabled.current ||
      selectionMode ||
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
      threshold.current = null
      unlisten?.()
      cancelWatch()
    }
  }, [cancelWatch])

  useEffect(() => {
    let disposed = false
    let changed = false
    let unsubscribe: (() => void) | undefined
    const readSetting = () =>
      getSetting('moveDroppedFiles').then(value => {
        if (!disposed && !changed) enabled.current = value
      })
    void onSettingChange('moveDroppedFiles', value => {
      changed = true
      if (!disposed) {
        enabled.current = value
        if (!value) cancelWatch()
      }
    })
      .then(
        stop => {
          if (disposed) return stop()
          unsubscribe = stop
          return readSetting()
        },
        () => (disposed ? undefined : readSetting())
      )
      .catch(() => undefined)
    return () => {
      disposed = true
      enabled.current = false
      unsubscribe?.()
    }
  }, [cancelWatch])

  const observeMove = useEffectEvent((event: PointerEvent) => {
    const current = watch.current
    const limit = threshold.current
    if (!current || event.pointerId !== current.origin.pointerId) return
    if (!(event.buttons & 1)) return cancelWatch()
    if (!limit || current.registered || currentCandidate()?.token !== current.origin.token) return
    if (
      Math.abs(event.clientX - current.origin.x) <= limit[0] &&
      Math.abs(event.clientY - current.origin.y) <= limit[1]
    )
      return
    current.registered = true
    const { iconId, pointerId, token } = current.origin
    void invoke('register_icon_drag_out_watch', { iconId, pointerId, token })
      .then(() => {
        if (watch.current !== current) cancelNativeWatch(token)
      })
      .catch(() => {
        if (watch.current === current) watch.current = null
      })
  })
  useEffect(() => {
    const onMove = (event: PointerEvent) => observeMove(event)
    const onEnd = (event: PointerEvent) => {
      if (watch.current?.origin.pointerId === event.pointerId) cancelWatch()
    }
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onEnd, true)
    window.addEventListener('pointercancel', onEnd, true)
    return () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onEnd, true)
      window.removeEventListener('pointercancel', onEnd, true)
    }
  }, [cancelWatch])

  const prepareDragOut = (
    context: DragContext,
    item: GridItem | undefined,
    event: ReactPointerEvent<HTMLDivElement>,
    tile: Parameters<typeof getDragOutOrigin>[3]
  ) => {
    cancelWatch()
    const dragOutOrigin =
      enabled.current && ready.current && threshold.current && !selectionMode
        ? getDragOutOrigin(context, item, event, tile)
        : undefined
    if (dragOutOrigin) watch.current = { origin: dragOutOrigin, registered: false }
    const captureTarget = captureIconDragOutPointer(event, Boolean(dragOutOrigin))
    return { dragOutOrigin, captureTarget }
  }

  return { cancelWatch, prepareDragOut }
}

function cancelNativeWatch(token: string) {
  void invoke('cancel_icon_drag_out_watch', { token }).catch(() => undefined)
}
