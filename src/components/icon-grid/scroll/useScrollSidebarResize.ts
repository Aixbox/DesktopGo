import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { clampNumber } from '../domain/geometry'
import { activateDragPointerCapture, releaseDragPointerCapture } from '../hooks/dragPointerCapture'

const WIDTH_PROPERTY = '--scroll-grid-sidebar-requested'
// The icon, grip and gutters use 6rem. Leave at least 3rem for the two lines of text.
const COMPACT_THRESHOLD_REM = 9

function readSidebar(handle: HTMLButtonElement) {
  const surface = handle.closest<HTMLElement>('.launchpad-scroll-layout')
  const sidebar = handle.closest<HTMLElement>('[data-scroll-group-sidebar]')
  if (!surface || !sidebar) return null
  const style = getComputedStyle(sidebar)
  return {
    surface,
    sidebar,
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    min: parseFloat(style.minWidth),
    max: parseFloat(style.maxWidth),
    width: sidebar.getBoundingClientRect().width,
  }
}

type SidebarSize = NonNullable<ReturnType<typeof readSidebar>>
interface ResizeSession {
  pointerId: number
  startX: number
  start: SidebarSize
  previousWidth: string
  previousCompact: boolean
}

export function useScrollSidebarResize(
  compact: boolean,
  onCompactChange: (value: boolean) => void
) {
  const handleRef = useRef<HTMLButtonElement>(null)
  const sessionRef = useRef<ResizeSession | null>(null)

  useEffect(() => {
    const handle = handleRef.current
    const size = handle && readSidebar(handle)
    if (!handle || !size) return
    const syncAria = () => {
      const current = readSidebar(handle)
      if (!current) return
      handle.setAttribute('aria-valuemin', String(Math.round(current.min)))
      handle.setAttribute('aria-valuemax', String(Math.round(current.max)))
      handle.setAttribute('aria-valuenow', String(Math.round(current.width)))
    }
    const observer = new ResizeObserver(syncAria)
    observer.observe(size.sidebar)
    window.addEventListener('resize', syncAria)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', syncAria)
      delete size.surface.dataset.sidebarResizing
      releaseDragPointerCapture(handle, sessionRef.current?.pointerId)
      sessionRef.current = null
    }
  }, [])

  // Keep the per-frame update on the shared CSS variable. Only a change of layout
  // needs a React render of the launchpad, including the sidebar drag preview.
  const resize = (size: SidebarSize, width: number) => {
    const next = clampNumber(width, size.min, size.max)
    const value = next === size.max ? 'var(--scroll-grid-sidebar-max)' : `${next / size.rem}rem`
    size.surface.style.setProperty(WIDTH_PROPERTY, value)
    const nextCompact = next < COMPACT_THRESHOLD_REM * size.rem
    if (nextCompact !== compact) onCompactChange(nextCompact)
  }

  const begin = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary || sessionRef.current) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget
    const start = readSidebar(handle)
    if (!start || handle.closest('[data-icon-dragging="true"]')) return
    activateDragPointerCapture(handle, event.pointerId)
    if (!handle.hasPointerCapture(event.pointerId)) return
    sessionRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      start,
      previousWidth: start.surface.style.getPropertyValue(WIDTH_PROPERTY),
      previousCompact: compact,
    }
    start.surface.dataset.sidebarResizing = 'true'
    resize(start, start.width)
  }

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const session = sessionRef.current
    if (session?.pointerId !== event.pointerId) return
    resize(session.start, session.start.width + event.clientX - session.startX)
  }

  const finish = (event: PointerEvent<HTMLButtonElement>) => {
    const session = sessionRef.current
    if (session?.pointerId !== event.pointerId) return
    sessionRef.current = null
    const { surface } = session.start
    if (event.type === 'pointerup') {
      resize(session.start, session.start.width + event.clientX - session.startX)
    } else {
      surface.style.setProperty(WIDTH_PROPERTY, session.previousWidth)
      onCompactChange(session.previousCompact)
    }
    delete surface.dataset.sidebarResizing
    releaseDragPointerCapture(event.currentTarget, event.pointerId)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const size = readSidebar(event.currentTarget)
    if (!size || sessionRef.current) return
    // Repeated key presses can arrive while the previous width is still animating.
    const requested = size.surface.style.getPropertyValue(WIDTH_PROPERTY)
    const defaultWidth = compact ? size.min : size.max
    const width = requested.endsWith('rem')
      ? clampNumber(parseFloat(requested) * size.rem, size.min, size.max)
      : defaultWidth
    const widths: Record<string, number> = {
      ArrowLeft: width - size.rem / 2,
      ArrowRight: width + size.rem / 2,
      Home: size.min,
      End: size.max,
    }
    if (!(event.key in widths)) return
    event.preventDefault()
    event.stopPropagation()
    resize(size, widths[event.key])
  }

  return {
    resizeProps: {
      ref: handleRef,
      onPointerDown: begin,
      onPointerMove: move,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onKeyDown: handleKeyDown,
    },
    toggleSidebar: () => {
      if (sessionRef.current) return
      const surface = handleRef.current?.closest<HTMLElement>('.launchpad-scroll-layout')
      surface?.style.removeProperty(WIDTH_PROPERTY)
      onCompactChange(!compact)
    },
  }
}
