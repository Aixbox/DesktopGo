import { WHEEL_PAGE_DELTA_THRESHOLD, WHEEL_PAGE_TRANSITION_MS } from '../constants'

const WHEEL_LINE_HEIGHT = 40
const WHEEL_SEQUENCE_GAP_MS = WHEEL_PAGE_TRANSITION_MS
const SCROLLABLE_OVERFLOW_VALUES = new Set(['auto', 'overlay', 'scroll'])

export interface WheelPageSequence {
  direction: number
  lastAt: number
  remainingDelta: number
  committed: boolean
  shouldStep: boolean
}

export function accumulateWheelPageInput(
  previous: WheelPageSequence | null,
  delta: number,
  timeStamp: number
): WheelPageSequence {
  const direction = Math.sign(delta)
  const magnitude = Math.abs(delta)
  const continuous =
    previous &&
    direction === previous.direction &&
    timeStamp - previous.lastAt < WHEEL_SEQUENCE_GAP_MS
      ? previous
      : null
  const remainingDelta = (continuous?.remainingDelta ?? 0) + magnitude
  const reachedThreshold = remainingDelta >= WHEEL_PAGE_DELTA_THRESHOLD
  const shouldStep = reachedThreshold && !continuous?.committed

  return {
    direction,
    lastAt: timeStamp,
    remainingDelta: reachedThreshold ? 0 : remainingDelta,
    committed: Boolean(continuous?.committed || shouldStep),
    shouldStep,
  }
}

export interface WheelPageEventLike {
  deltaX: number
  deltaY: number
  deltaMode: number
}

export function normalizeWheelPageDelta(
  delta: number,
  deltaMode: number,
  viewportHeight: number
): number {
  if (!Number.isFinite(delta)) return 0
  if (deltaMode === 1) return delta * WHEEL_LINE_HEIGHT
  if (deltaMode === 2) return delta * Math.max(viewportHeight, WHEEL_PAGE_DELTA_THRESHOLD)
  return delta
}

export function getPrimaryWheelDelta(
  event: WheelPageEventLike,
  viewport: Pick<HTMLElement, 'clientHeight' | 'clientWidth'>
): number {
  const mode = event.deltaMode
  const useVertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX)
  const delta = useVertical ? event.deltaY : event.deltaX
  const viewportSize = mode === 2 ? (useVertical ? viewport.clientHeight : viewport.clientWidth) : 0
  return normalizeWheelPageDelta(delta, mode, viewportSize)
}

export function canNestedScrollConsumeWheel(
  target: HTMLElement | null,
  root: HTMLElement,
  deltaX: number,
  deltaY: number,
  getStyle: (element: HTMLElement) => Pick<CSSStyleDeclaration, 'overflowX' | 'overflowY'>
): boolean {
  if (Math.abs(deltaX) < 0.1 && Math.abs(deltaY) < 0.1) return false

  let element = target
  while (element && element !== root) {
    const style = getStyle(element)
    if (
      Math.abs(deltaY) >= Math.abs(deltaX) &&
      SCROLLABLE_OVERFLOW_VALUES.has(style.overflowY) &&
      (deltaY < 0
        ? element.scrollTop > 0
        : element.scrollTop < element.scrollHeight - element.clientHeight)
    ) {
      return true
    }
    if (
      Math.abs(deltaX) > Math.abs(deltaY) &&
      SCROLLABLE_OVERFLOW_VALUES.has(style.overflowX) &&
      (deltaX < 0
        ? element.scrollLeft > 0
        : element.scrollLeft < element.scrollWidth - element.clientWidth)
    ) {
      return true
    }
    element = element.parentElement
  }

  return false
}
