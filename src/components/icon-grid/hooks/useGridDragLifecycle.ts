import { useEffect, type MutableRefObject, type PointerEvent } from 'react'
import type { DragState, PendingDrag } from '../state/types'
import { usePointerDragController } from './usePointerDragController'
import { useDirectIconDragOut } from './useDirectIconDragOut'
import { armGridPointerDrag, pressedItem, type GridPointerStart } from './gridPointerStart'

type TilePress = PointerEvent<HTMLDivElement>

interface DragControllerRefs {
  beginDrag: MutableRefObject<(pending: PendingDrag, x: number, y: number) => void>
  onDragMove: MutableRefObject<(pointerId: number, x: number, y: number) => void>
  flushDragMove: MutableRefObject<(pointerId: number, x: number, y: number) => void>
  finishDrag: MutableRefObject<(pointerId: number) => void>
  clearPending: MutableRefObject<() => void>
  abortPending: MutableRefObject<(pointerId: number) => void>
  cancelDrag: MutableRefObject<(pointerId: number) => void>
}

interface DragControllerActions {
  beginDrag: (pending: PendingDrag, x: number, y: number) => void
  onDragMove: (pointerId: number, x: number, y: number) => void
  flushDragMove: (pointerId: number, x: number, y: number) => void
  finishDrag: (pointerId: number) => void
  clearPending: () => void
  abortPending: (pointerId: number) => void
  cancelDrag: (pointerId: number) => void
}

interface UseGridDragLifecycleParams {
  pointerStart: GridPointerStart
  pendingRef: MutableRefObject<PendingDrag | null>
  dragRef: MutableRefObject<DragState | null>
  controllerRefs: DragControllerRefs
  actions: DragControllerActions
  pendingMoveTolerance: number
  selectionMode: boolean
  suppressClickUntilRef: MutableRefObject<number>
}

function updateDragControllerRefs(refs: DragControllerRefs, actions: DragControllerActions) {
  refs.beginDrag.current = actions.beginDrag
  refs.onDragMove.current = actions.onDragMove
  refs.flushDragMove.current = actions.flushDragMove
  refs.finishDrag.current = actions.finishDrag
  refs.clearPending.current = actions.clearPending
  refs.abortPending.current = actions.abortPending
  refs.cancelDrag.current = actions.cancelDrag
}

export function useGridDragLifecycle({
  pointerStart,
  pendingRef,
  dragRef,
  controllerRefs,
  actions,
  pendingMoveTolerance,
  selectionMode,
  suppressClickUntilRef,
}: UseGridDragLifecycleParams) {
  const { pendingPointerCaptureTargetRef } = pointerStart
  const { cancelWatch, prepareDragOut } = useDirectIconDragOut(
    selectionMode,
    () => {
      const active = dragRef.current
      return active
        ? active.draggingIds.length === 1
          ? active.dragOutOrigin
          : undefined
        : pendingRef.current?.dragOutOrigin
    },
    (pointerId, pending) => {
      suppressClickUntilRef.current = performance.now() + 300
      const active = dragRef.current
      if (active?.pointerId === pointerId) {
        // Auto-opening a folder can change the committed source before handoff.
        if (pending && active.sourceFolderId) {
          pending.context = 'folder'
          pending.sourceFolderId = active.sourceFolderId
        }
        controllerRefs.cancelDrag.current(pointerId)
      } else controllerRefs.abortPending.current(pointerId)
    },
    (pending, capture, x, y) => {
      if (dragRef.current || pendingRef.current) return false
      const item = pressedItem(pointerStart.itemById, pending)
      if (item?.kind !== 'icon' || item.icon.id !== pending.dragOutOrigin?.iconId) return false
      suppressClickUntilRef.current = performance.now() + 300
      pendingPointerCaptureTargetRef.current = capture.isConnected ? capture : document.body
      pendingRef.current = pending
      actions.beginDrag(pending, x, y)
      actions.flushDragMove(pending.pointerId, x, y)
      return Boolean(dragRef.current)
    },
    (pointerId, x, y) => {
      controllerRefs.flushDragMove.current(pointerId, x, y)
      controllerRefs.finishDrag.current(pointerId)
    }
  )
  const armPointerControllerSession = () => updateDragControllerRefs(controllerRefs, actions)

  useEffect(() => {
    armPointerControllerSession()
  })

  useEffect(() => {
    const cancelActiveInteractions = () => {
      cancelWatch()
      const activeDrag = dragRef.current
      if (activeDrag) {
        controllerRefs.cancelDrag.current(activeDrag.pointerId)
        return
      }
      if (pendingRef.current) controllerRefs.clearPending.current()
    }

    const handleWindowBlur = () => cancelActiveInteractions()
    const handleDocumentVisibilityChange = () => {
      if (document.visibilityState === 'hidden') cancelActiveInteractions()
    }
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (!dragRef.current && !pendingRef.current) {
        cancelWatch()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      cancelActiveInteractions()
    }

    window.addEventListener('blur', handleWindowBlur)
    document.addEventListener('visibilitychange', handleDocumentVisibilityChange)
    window.addEventListener('keydown', handleEscape, true)
    return () => {
      window.removeEventListener('blur', handleWindowBlur)
      document.removeEventListener('visibilitychange', handleDocumentVisibilityChange)
      window.removeEventListener('keydown', handleEscape, true)
    }
  }, [cancelWatch, controllerRefs.cancelDrag, controllerRefs.clearPending, dragRef, pendingRef])

  usePointerDragController({
    pendingRef,
    dragRef,
    beginDragFnRef: controllerRefs.beginDrag,
    onDragMoveFnRef: controllerRefs.onDragMove,
    flushDragMoveFnRef: controllerRefs.flushDragMove,
    finishDragFnRef: controllerRefs.finishDrag,
    clearPendingFnRef: controllerRefs.clearPending,
    abortPendingFnRef: controllerRefs.abortPending,
    cancelDragFnRef: controllerRefs.cancelDrag,
    pendingMoveTolerance,
  })

  const hasPendingDragOut = (pointerId: number) =>
    pendingRef.current?.pointerId === pointerId && Boolean(pendingRef.current.activateOnMove)
  const handlers = {
    ...pointerStart,
    pendingRef,
    armPointerControllerSession,
    prepareDragOut,
    beginDrag: actions.beginDrag,
  }
  return {
    hasPendingDragOut,
    handleTilePointerDown: (event: TilePress, itemId: string) =>
      armGridPointerDrag(handlers, event, { context: 'outer', sourceFolderId: null, itemId }),
    handleFolderTilePointerDown: (event: TilePress, folderId: string, itemId: string) =>
      armGridPointerDrag(handlers, event, { context: 'folder', sourceFolderId: folderId, itemId }),
    handleDockItemPointerDown: (event: TilePress, itemId: string) =>
      armGridPointerDrag(handlers, event, { context: 'dock', sourceFolderId: null, itemId }),
  }
}
