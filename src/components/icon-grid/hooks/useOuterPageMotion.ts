import { useLayoutEffect, useRef, useState } from 'react'
import { useReducedMotion } from 'framer-motion'
import { EDGE_PAGING, quarticOut } from '../domain/edgePagingPolicy'
import { pageSlideProgress, resolvePageSlideDuration } from '../domain/motionTokens'
import { animatePageOffset, readPageOffset } from '../views/pageTranslationMotion'
import type { OuterGridPageData } from '../views/OuterGridPageLayer'
import type { EdgePagingControl } from './useEdgeAutoPaging'
import type { PageSwipeVisual } from './usePageSwipePreview'
import type { WheelPageMotion } from './useWheelPageStep'

type Motion = ReturnType<typeof animatePageOffset>
interface PageTransition {
  from: OuterGridPageData
  toPage: number
  distance: number
  duration: number
  easing: (progress: number) => number
  offset: number
}

interface PageMotionState {
  page: number
  transition: PageTransition | null
}

export function useOuterPageMotion(
  data: OuterGridPageData,
  width: number,
  edge?: EdgePagingControl,
  swipe?: PageSwipeVisual,
  wheel?: WheelPageMotion
) {
  const reduced = useReducedMotion() ?? false
  const previous = useRef(data)
  const [motionState, setMotionState] = useState<PageMotionState>({
    page: data.page,
    transition: null,
  })
  const pageReady = motionState.page === data.page
  const pageTransition = pageReady ? motionState.transition : null
  const oldPageLayerRef = useRef<HTMLDivElement>(null)
  const currentPageLayerRef = useRef<HTMLDivElement>(null)
  const peekLayerRef = useRef<HTMLDivElement>(null)
  const peekMotion = useRef<Motion | null>(null)
  const start = edge?.onTransitionStart
  const end = edge?.onTransitionEnd
  const phase = edge?.state.phase
  const direction = edge?.state.target?.direction
  const takeHandoff = swipe?.takeHandoff
  const setPageTransitioning = swipe?.setPageTransitioning
  const startWheelTransition = wheel?.startPageTransition
  const completeWheelTransition = wheel?.completePageTransition
  const cancelWheelTransition = wheel?.cancelPageTransition

  useLayoutEffect(() => cancelWheelTransition, [cancelWheelTransition])

  useLayoutEffect(() => {
    if (previous.current.page !== data.page) {
      const released = takeHandoff?.(previous.current.page, data.page)
      const track = peekLayerRef.current
      const rtl = track && getComputedStyle(track).direction === 'rtl'
      const pitch =
        released?.width ?? (track?.offsetWidth || track?.getBoundingClientRect().width || width)
      const direction = (data.page > previous.current.page ? 1 : -1) * (rtl ? -1 : 1)
      const wheelTransition = startWheelTransition?.(data.page) ?? false
      const edgeTransition = !wheelTransition && !released && data.dragContext === 'outer'
      setMotionState({
        page: data.page,
        transition: {
          from: previous.current,
          toPage: data.page,
          offset: released?.offset ?? 0,
          distance: direction * pitch,
          duration: edgeTransition ? EDGE_PAGING.pageDuration : resolvePageSlideDuration(released),
          easing: edgeTransition ? quarticOut : pageSlideProgress,
        },
      })
      start?.(data.page)
    }
    previous.current = data
  }, [data, start, takeHandoff, width, startWheelTransition])

  useLayoutEffect(() => {
    setPageTransitioning?.(pageTransition !== null)
    return () => {
      setPageTransitioning?.(false)
    }
  }, [pageTransition, setPageTransitioning])

  useLayoutEffect(() => {
    const node = peekLayerRef.current
    if (!node || phase === 'paging' || !pageReady || pageTransition) return
    peekMotion.current?.cancel()
    const target =
      phase === 'peeking' ? (direction === 'left' ? 1 : -1) * EDGE_PAGING.peekDistance : 0
    peekMotion.current = animatePageOffset(
      node,
      readPageOffset(node),
      target,
      reduced ? 0 : EDGE_PAGING.peekDuration
    )
    return () => {
      peekMotion.current?.cancel()
    }
  }, [phase, direction, reduced, pageReady, pageTransition])

  useLayoutEffect(() => {
    if (!pageTransition) return
    const old = oldPageLayerRef.current
    const current = currentPageLayerRef.current
    const peek = peekLayerRef.current
    if (!old || !current || !peek) return
    let cancelled = false
    let completionFrame: number | null = null
    peekMotion.current?.cancel()
    const duration = reduced ? 0 : pageTransition.duration
    const { distance, offset, easing } = pageTransition
    const motions = [
      animatePageOffset(old, offset, -distance, duration, { easing }),
      // Whole-page opacity would isolate native backdrop sampling from the wallpaper.
      animatePageOffset(current, distance + offset, 0, duration, { easing }),
      animatePageOffset(peek, readPageOffset(peek), 0, duration, { easing }),
    ]
    void Promise.all(motions.map(motion => motion.finished)).then(() => {
      if (cancelled) return
      completionFrame = window.requestAnimationFrame(() => {
        if (cancelled) return
        end?.(pageTransition.toPage)
        setMotionState({ page: pageTransition.toPage, transition: null })
        completeWheelTransition?.()
      })
    })
    return () => {
      cancelled = true
      if (completionFrame !== null) window.cancelAnimationFrame(completionFrame)
      motions.forEach(motion => motion.cancel())
    }
  }, [pageTransition, reduced, end, completeWheelTransition])

  return {
    pageReady,
    pageTransition,
    incomingStart: pageTransition && !reduced ? pageTransition.distance + pageTransition.offset : 0,
    oldPageLayerRef,
    currentPageLayerRef,
    peekLayerRef,
  }
}
