import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react'
import {
  accumulateScrollGroupWheelInput,
  hasNestedVerticalScroll,
  normalizeWheelPageDelta,
  type ScrollGroupWheelSequence,
} from '../domain/wheelPagePolicy'

const EXCLUDED_TARGETS = [
  '[data-icon-dragging="true"]',
  '[data-sidebar-resizing="true"]',
  '[data-folder-scrollable]',
  '[data-grid-mode-nav]',
  '[data-dock]',
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
].join(',')

const BLOCKING_INTERACTIONS = [
  '[aria-modal="true"]',
  '[role="menu"]',
  '[data-search-floating-menu]',
  '[data-scroll-group-id] [aria-pressed="true"]', // dnd-kit's active sidebar sortable
].join(',')

interface ScrollGroupWheelParams {
  containerRef: RefObject<HTMLDivElement | null>
  currentPage: number
  groupCount: number
  disabled: boolean
  onActivePageChange: (page: number) => void
}

function isGridWheel(event: WheelEvent, viewport: HTMLDivElement) {
  if (event.defaultPrevented || event.ctrlKey || event.buttons || event.shiftKey) return false
  if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return false
  const target = event.target
  return (
    target instanceof Element &&
    !target.closest(EXCLUDED_TARGETS) &&
    !hasNestedVerticalScroll(target, viewport, element => window.getComputedStyle(element))
  )
}

/** Only the main scroll viewport participates; sidebar groups have no slide animation to await. */
export function useScrollGroupWheel({
  containerRef,
  currentPage,
  groupCount,
  disabled,
  onActivePageChange,
}: ScrollGroupWheelParams) {
  const sequence = useRef<ScrollGroupWheelSequence | null>(null)
  const wheelTarget = useRef<{ page: number; direction: number } | null>(null)
  const selectGroup = useEffectEvent(onActivePageChange)

  useLayoutEffect(() => {
    const viewport = containerRef.current
    const target = wheelTarget.current
    wheelTarget.current = null
    if (target?.page !== currentPage) sequence.current = null
    if (!viewport || disabled || groupCount < 2) return

    if (target?.page === currentPage) {
      // Measure the destination only after its tiles have been laid out.
      viewport.scrollTop = target.direction < 0 ? viewport.scrollHeight - viewport.clientHeight : 0
    }

    const onWheel = (event: WheelEvent) => {
      if (!isGridWheel(event, viewport)) return
      const delta = normalizeWheelPageDelta(event.deltaY, event.deltaMode, viewport.clientHeight)
      if (Math.abs(delta) < 0.1) return
      const next = accumulateScrollGroupWheelInput(
        sequence.current,
        delta,
        event.timeStamp,
        viewport
      )
      sequence.current = next
      if (!next.shouldStep) return
      const page = currentPage + next.direction
      if (page < 0 || page >= groupCount) return
      if (viewport.ownerDocument.querySelector(BLOCKING_INTERACTIONS)) {
        sequence.current = null
        return
      }
      event.preventDefault()
      wheelTarget.current = { page, direction: next.direction }
      selectGroup(page)
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => viewport.removeEventListener('wheel', onWheel)
  }, [containerRef, currentPage, disabled, groupCount])
}
