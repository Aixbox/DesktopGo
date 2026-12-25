import { WHEEL_PAGE_DELTA_THRESHOLD } from '../constants'

const WHEEL_LINE_HEIGHT = 40
// Require two normalized lines before a small scroll can switch sidebar groups.
const SCROLL_GROUP_DELTA_THRESHOLD = 2 * WHEEL_LINE_HEIGHT
const WHEEL_SEQUENCE_GAP_MS = 260
const SCROLLABLE_OVERFLOW_VALUES = new Set(['auto', 'overlay', 'scroll'])

export interface WheelPageSequence {
  direction: number
  lastAt: number
  remainingDelta: number
  committed: boolean
  shouldStep: boolean
}

function isContinuous(previous: WheelPageSequence, timeStamp: number) {
  return timeStamp - previous.lastAt < WHEEL_SEQUENCE_GAP_MS
}

export function accumulateWheelPageInput(
  previous: WheelPageSequence | null,
  delta: number,
  timeStamp: number,
  threshold = WHEEL_PAGE_DELTA_THRESHOLD
): WheelPageSequence {
  const direction = Math.sign(delta)
  const magnitude = Math.abs(delta)
  const continuous =
    previous && direction === previous.direction && isContinuous(previous, timeStamp)
      ? previous
      : null
  const remainingDelta = (continuous?.remainingDelta ?? 0) + magnitude
  const reachedThreshold = remainingDelta >= threshold
  const shouldStep = reachedThreshold && !continuous?.committed

  return {
    direction,
    lastAt: timeStamp,
    remainingDelta: reachedThreshold ? 0 : remainingDelta,
    committed: Boolean(continuous?.committed || shouldStep),
    shouldStep,
  }
}

export interface ScrollGroupWheelSequence extends WheelPageSequence {
  consumedDirection: number
}

export function accumulateScrollGroupWheelInput(
  previous: ScrollGroupWheelSequence | null,
  delta: number,
  timeStamp: number,
  viewport: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>
): ScrollGroupWheelSequence {
  const input = accumulateWheelPageInput(previous, delta, timeStamp, SCROLL_GROUP_DELTA_THRESHOLD)
  // scrollTop can be fractional even though both heights are rounded to CSS pixels.
  const remaining = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop
  const canScroll = delta < 0 ? viewport.scrollTop > 1 : remaining > 1
  // A gesture spent scrolling the list or switching groups stays spent through its
  // inertial tail, even if a tiny opposite delta briefly reverses the accumulator.
  const consumed = previous && isContinuous(previous, timeStamp) ? previous.consumedDirection : 0
  const shouldStep = !canScroll && input.shouldStep && consumed !== input.direction
  return {
    ...input,
    shouldStep,
    consumedDirection: canScroll || shouldStep ? input.direction : consumed,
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

/** Sidebar groups yield to nested lists even at the ends of those lists. */
export function hasNestedVerticalScroll(
  target: Element,
  root: Element,
  getStyle: (element: Element) => Pick<CSSStyleDeclaration, 'overflowY'>
): boolean {
  for (
    let element: Element | null = target;
    element && element !== root;
    element = element.parentElement
  ) {
    if (
      element.scrollHeight > element.clientHeight &&
      SCROLLABLE_OVERFLOW_VALUES.has(getStyle(element).overflowY)
    ) {
      return true
    }
  }
  return false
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
