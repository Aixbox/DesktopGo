import type { MutableRefObject, PointerEvent as ReactPointerEvent } from 'react'
import type { GridItem } from '../model'
import type { PendingDrag } from '../state/types'
import { captureDragOriginFocus } from './dragFocus'
import type { useDirectIconDragOut } from './useDirectIconDragOut'

type TilePress = ReactPointerEvent<HTMLDivElement>
type Source = Pick<PendingDrag, 'context' | 'sourceFolderId' | 'itemId'>

export interface GridPointerStart {
  itemById: ReadonlyMap<string, GridItem>
  pendingPointerCaptureTargetRef: MutableRefObject<HTMLElement | null>
  dragOriginFocusRef: MutableRefObject<HTMLElement | null>
  timerRef: MutableRefObject<number | null>
  clearTimer: () => void
  longPressMs: number
  compactOuterDrop?: boolean
}

interface GridPointerHandlers extends GridPointerStart {
  pendingRef: MutableRefObject<PendingDrag | null>
  armPointerControllerSession: () => void
  prepareDragOut: ReturnType<typeof useDirectIconDragOut>['prepareDragOut']
  beginDrag: (pending: PendingDrag, x: number, y: number) => void
}

export function pressedItem(items: GridPointerStart['itemById'], source: Source) {
  if (source.context !== 'folder') return items.get(source.itemId)
  const folder = items.get(`folder:${source.sourceFolderId}`)
  return folder?.kind === 'folder'
    ? folder.children.find(child => child.key === source.itemId)
    : undefined
}

export function armGridPointerDrag(params: GridPointerHandlers, event: TilePress, source: Source) {
  const { pendingRef } = params
  if (event.button !== 0) return
  params.armPointerControllerSession()
  params.dragOriginFocusRef.current = captureDragOriginFocus(event.currentTarget)
  const rect = event.currentTarget.getBoundingClientRect()
  // Preview gestures always reorder locally, even when dragging out to Explorer is enabled.
  const preview = Boolean(event.currentTarget.closest?.('[data-layout-preview]'))
  const pending: PendingDrag = {
    ...source,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
  }
  const { dragOutOrigin, captureTarget } = params.prepareDragOut(
    preview ? undefined : pressedItem(params.itemById, source),
    event,
    rect,
    pending
  )
  params.pendingPointerCaptureTargetRef.current = captureTarget
  pending.dragOutOrigin = dragOutOrigin
  pending.activateOnMove = Boolean(
    preview || dragOutOrigin || (source.context === 'outer' && params.compactOuterDrop)
  )
  pendingRef.current = pending
  params.clearTimer()
  params.timerRef.current = window.setTimeout(() => {
    if (pendingRef.current === pending) params.beginDrag(pending, pending.startX, pending.startY)
  }, params.longPressMs)
}
