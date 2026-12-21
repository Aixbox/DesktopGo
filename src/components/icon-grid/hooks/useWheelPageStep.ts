import { useCallback, useLayoutEffect, useRef, type MutableRefObject, type WheelEvent } from 'react'
import {
  accumulateWheelPageInput,
  canNestedScrollConsumeWheel,
  getPrimaryWheelDelta,
  type WheelPageSequence,
} from '../domain/wheelPagePolicy'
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
  startPageTransition: (page: number) => boolean
  completePageTransition: () => void
  cancelPageTransition: () => void
}

const canPage = ({ enabled, folderOpen, dragContext, pageCount }: WheelPagingParams) =>
  enabled && pageCount > 1 && (dragContext === 'outer' || (!dragContext && !folderOpen))

/** Manual paging cancels edge alarms before sharing the page-transition lifecycle. */
export function useWheelPageStep(params: WheelPagingParams) {
  const paramsRef = useRef(params)
  const sequenceRef = useRef<WheelPageSequence | null>(null)
  const pendingDirectionRef = useRef(0)
  const transitioningRef = useRef(false)
  const wheelTransitionTargetRef = useRef<number | null>(null)

  useLayoutEffect(() => {
    paramsRef.current = params
  })

  const clearWheelInput = useCallback(() => {
    sequenceRef.current = null
    pendingDirectionRef.current = 0
    wheelTransitionTargetRef.current = null
  }, [])

  useLayoutEffect(() => {
    clearWheelInput()
  }, [params.layoutResetToken, params.enabled, params.folderOpen, clearWheelInput])

  const stepPage = useCallback((direction: number) => {
    const current = paramsRef.current
    if (!canPage(current)) return
    const nextPage = current.currentPageRef.current + direction
    if (nextPage < 0 || nextPage >= current.pageCount) return

    current.clearEdgeSwitchTimer()
    if (current.dragContext === 'outer') current.clearOuterDragInteractionForPageSwitch()

    transitioningRef.current = true
    wheelTransitionTargetRef.current = nextPage
    current.currentPageRef.current = nextPage
    current.setCurrentPage(nextPage)
  }, [])

  const startPageTransition = useCallback(
    (page: number) => {
      const fromWheel = wheelTransitionTargetRef.current === page
      if (!fromWheel) clearWheelInput()
      wheelTransitionTargetRef.current = null
      transitioningRef.current = true
      return fromWheel
    },
    [clearWheelInput]
  )

  const completePageTransition = useCallback(() => {
    transitioningRef.current = false
    const direction = pendingDirectionRef.current
    pendingDirectionRef.current = 0
    if (direction !== 0) stepPage(direction)
  }, [stepPage])

  const cancelPageTransition = useCallback(() => {
    clearWheelInput()
    transitioningRef.current = false
  }, [clearWheelInput])

  const onWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      const currentParams = paramsRef.current
      if (event.defaultPrevented || event.ctrlKey || !canPage(currentParams)) return
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-dock], [data-pagination], [data-folder-scrollable]')) return

      const delta = getPrimaryWheelDelta(event, event.currentTarget)
      if (Math.abs(delta) < 0.1) return
      if (
        canNestedScrollConsumeWheel(
          target,
          event.currentTarget,
          event.deltaX,
          event.deltaY,
          element => window.getComputedStyle(element)
        )
      ) {
        return
      }
      event.preventDefault()

      const next = accumulateWheelPageInput(sequenceRef.current, delta, event.timeStamp)
      sequenceRef.current = next
      if (!next.shouldStep) return

      const nextPage = currentParams.currentPageRef.current + next.direction
      if (nextPage < 0 || nextPage >= currentParams.pageCount) {
        pendingDirectionRef.current = 0
        return
      }
      if (transitioningRef.current) pendingDirectionRef.current = next.direction
      else stepPage(next.direction)
    },
    [stepPage]
  )

  return { onWheel, motion: { startPageTransition, completePageTransition, cancelPageTransition } }
}
