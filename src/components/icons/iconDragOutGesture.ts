export type DragOutResult = 'cancelled' | 'retained' | 'moved' | { reentered: [number, number] }

export function hasDragOutTravel(
  start: { x: number; y: number },
  pointer: { clientX: number; clientY: number; buttons: number }
): boolean {
  return (
    pointer.buttons === 1 && Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) >= 5
  )
}
