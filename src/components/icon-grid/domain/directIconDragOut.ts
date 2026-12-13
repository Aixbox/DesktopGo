import type { GridItem } from '../model'

export interface DragOutOrigin {
  iconId: string
  token: string
  pointerId: number
  x: number
  y: number
  anchorX: number
  anchorY: number
}

export function getDragOutOrigin(
  item: GridItem | undefined,
  pointer: Pick<PointerEvent, 'pointerId' | 'pointerType' | 'isPrimary' | 'clientX' | 'clientY'>,
  tile: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>
): DragOutOrigin | undefined {
  if (
    pointer.pointerType !== 'mouse' ||
    !pointer.isPrimary ||
    item?.kind !== 'icon' ||
    !item.icon.drag_out_kind
  )
    return
  return {
    iconId: item.icon.id,
    token: crypto.randomUUID(),
    pointerId: pointer.pointerId,
    x: pointer.clientX,
    y: pointer.clientY,
    anchorX: tile.width > 0 ? (pointer.clientX - tile.left) / tile.width : 0.5,
    anchorY: tile.height > 0 ? (pointer.clientY - tile.top) / tile.height : 0.5,
  }
}

export function outsideDragViewport(
  pointer: Pick<PointerEvent, 'clientX' | 'clientY'>,
  width: number,
  height: number
) {
  return (
    width > 0 &&
    height > 0 &&
    (pointer.clientX < 0 ||
      pointer.clientX >= width ||
      pointer.clientY < 0 ||
      pointer.clientY >= height)
  )
}
