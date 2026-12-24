import { useCallback, useLayoutEffect, useRef, type MutableRefObject, type WheelEvent } from 'react'
import {
  accumulatePagedWheelInput,
  type PagedWheelSequence,
  type WheelPagePace,
  type WheelStep,
} from '../domain/pagedWheelInput'
import { canNestedScrollConsumeWheel, getPrimaryWheelDelta } from '../domain/wheelPagePolicy'
import type { DragContext } from '../model'

interface WheelPagingParams {
  pageCount: number
  currentPageRef: MutableRefObject<number>
  setCurrentPage: (page: number) => void
  clearEdgeSwitchTimer: () => void
  clearOuterDragInteractionForPageSwitch: () => void
  layoutResetToken: number
  enabled: boolean
  folderOpen: boolean
  dragContext: DragContext | undefined
}

export interface WheelPageMotion {
  startPageTransition: (page: number) => WheelPagePace | null
  completePageTransition: () => void
  cancelPageTransition: () => void
}

const canPage = ({ enabled, folderOpen, dragContext, pageCount }: WheelPagingParams) =>
  enabled && pageCount > 1 && (dragContext === 'outer' || (!dragContext && !folderOpen))

function readPageDelta(event: WheelEvent<HTMLDivElement>) {
  const target = event.target as HTMLElement | null
  if (target?.closest('[data-dock], [data-pagination], [data-folder-scrollable]')) return 0
  const delta = getPrimaryWheelDelta(event, event.currentTarget)
  if (Math.abs(delta) < 0.1) return 0
  if (
    canNestedScrollConsumeWheel(target, event.currentTarget, event.deltaX, event.deltaY, element =>
      window.getComputedStyle(element)
    )
  ) {
    return 0
  }
  return delta
}

/** Manual paging cancels edge alarms before sharing the page-transition lifecycle. */
export function useWheelPageStep(params: WheelPagingParams) {
  const paramsRef = useRef(params)
  const sequenceRef = useRef<PagedWheelSequence | null>(null)
  const pendingRef = useRef<WheelStep | null>(null)
  const transitioningRef = useRef(false)
  const wheelTargetRef = useRef<{ page: number; pace: WheelPagePace } | null>(null)

  useLayoutEffect(() => {
    paramsRef.current = params
  })

  const clearWheelInput = useCallback(() => {
    sequenceRef.current = null
    pendingRef.current = null
    wheelTargetRef.current = null
  }, [])

  useLayoutEffect(() => {
    clearWheelInput()
  }, [params.layoutResetToken, params.enabled, params.folderOpen, clearWheelInput])

  const stepPage = useCallback((step: WheelStep) => {
    const current = paramsRef.current
    if (!canPage(current)) return
    const nextPage = current.currentPageRef.current + step.direction
    if (nextPage < 0 || nextPage >= current.pageCount) {
      pendingRef.current = null
      return
    }
    if (transitioningRef.current) {
      pendingRef.current = step
      return
    }

    current.clearEdgeSwitchTimer()
    if (current.dragContext === 'outer') current.clearOuterDragInteractionForPageSwitch()

    transitioningRef.current = true
    wheelTargetRef.current = { page: nextPage, pace: step.pace }
    current.currentPageRef.current = nextPage
    current.setCurrentPage(nextPage)
  }, [])

  const startPageTransition = useCallback(
    (page: number) => {
      const target = wheelTargetRef.current
      if (target?.page !== page) clearWheelInput()
      wheelTargetRef.current = null
      transitioningRef.current = true
      return target?.page === page ? target.pace : null
    },
    [clearWheelInput]
  )

  const completePageTransition = useCallback(() => {
    transitioningRef.current = false
    const pending = pendingRef.current
    pendingRef.current = null
    if (pending) stepPage(pending)
  }, [stepPage])

  const cancelPageTransition = useCallback(() => {
    clearWheelInput()
    transitioningRef.current = false
  }, [clearWheelInput])

  const onWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      const currentParams = paramsRef.current
      if (event.defaultPrevented || event.ctrlKey || !canPage(currentParams)) return
      const delta = readPageDelta(event)
      if (!delta) return
      event.preventDefault()

      const { sequence, step } = accumulatePagedWheelInput(sequenceRef.current, delta, event)
      sequenceRef.current = sequence
      if (pendingRef.current?.direction !== Math.sign(delta)) pendingRef.current = null
      if (step) stepPage(step)
    },
    [stepPage]
  )

  return { onWheel, motion: { startPageTransition, completePageTransition, cancelPageTransition } }
}
