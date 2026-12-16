import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { hasTranscriptSelection } from './aiOrganizePanelInteraction'
import { isNearScrollBottom } from './aiOrganizePanelModel'

export function useTranscriptScroll(sessionId: string | null, visible: boolean) {
  const transcriptRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  const [showScrollToBottom, setShowScrollToBottom] = useState(false)
  const scrollToBottom = useCallback(() => {
    followRef.current = true
    const view = transcriptRef.current
    if (view) view.scrollTop = view.scrollHeight
    setShowScrollToBottom(false)
  }, [])

  useLayoutEffect(() => {
    const view = transcriptRef.current
    if (!visible || !view) return
    followRef.current = true
    let previousTop = view.scrollTop
    const onScroll = () => {
      const atEnd = isNearScrollBottom(view, 1)
      if (atEnd) followRef.current = true
      else if (view.scrollTop < previousTop) followRef.current = false
      previousTop = view.scrollTop
      setShowScrollToBottom(!atEnd)
    }
    const resize = () => {
      // A collapsed step can temporarily make the transcript shorter than the
      // viewport. Re-enable following once the whole conversation fits again.
      if (isNearScrollBottom(view, 1)) followRef.current = true
      if (followRef.current && !hasTranscriptSelection(view)) {
        view.scrollTop = view.scrollHeight
        previousTop = view.scrollTop
      }
      setShowScrollToBottom(!isNearScrollBottom(view, 1))
    }
    const pauseForDetails = (event: MouseEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('summary,button[aria-expanded]')) {
        followRef.current = false
      }
    }
    const observer = new ResizeObserver(resize)
    observer.observe(view)
    if (view.firstElementChild) observer.observe(view.firstElementChild)
    view.addEventListener('scroll', onScroll, { passive: true })
    view.addEventListener('click', pauseForDetails, true)
    resize()
    return () => {
      observer.disconnect()
      view.removeEventListener('scroll', onScroll)
      view.removeEventListener('click', pauseForDetails, true)
    }
  }, [sessionId, visible])

  return { transcriptRef, followRef, showScrollToBottom, scrollToBottom }
}
