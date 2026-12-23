import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import type { FocusedItemVisual, MenuRect } from './focusedItemMenuGeometry'
import { isFocusTargetInteraction, readFocusedItemVisual } from './focusedItemVisual'

interface FocusSnapshot {
  shiftPointer: boolean
  item: MenuRect
  visual: FocusedItemVisual
  viewport: MenuRect
  direction: 'ltr' | 'rtl'
}

interface PendingMenu {
  target: HTMLElement
  shiftPointer: boolean
}

type MenuSession = FocusSnapshot | PendingMenu

export function useFocusedItemMenu(disabled: boolean, deferOpen: boolean, onOpen?: () => void) {
  const menuId = useId()
  const targetRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const restoreFocusRef = useRef(false)
  const [session, setSession] = useState<MenuSession | null>(null)
  const pending = session && 'target' in session ? session : null
  const snapshot = session && 'visual' in session ? session : null
  const open = snapshot !== null && !disabled
  if (disabled && session) setSession(null)
  const setContent = useCallback((node: HTMLDivElement | null) => {
    contentRef.current = node
  }, [])
  const close = useCallback((restoreFocus = false) => {
    restoreFocusRef.current = restoreFocus
    setSession(null)
  }, [])
  const present = useCallback(
    ({ target, shiftPointer }: PendingMenu) => {
      if (target !== targetRef.current || !target.isConnected) {
        close()
        return
      }
      restoreFocusRef.current = false
      const viewport = document.getElementById('root')?.getBoundingClientRect() ?? {
        left: 0,
        top: 0,
        width: window.innerWidth,
        height: window.innerHeight,
      }
      const direction = window.getComputedStyle(target).direction === 'rtl' ? 'rtl' : 'ltr'
      setSession({
        shiftPointer,
        item: target.getBoundingClientRect(),
        visual: readFocusedItemVisual(target),
        viewport,
        direction,
      })
      onOpen?.()
    },
    [close, onOpen]
  )
  // The returning folder paints its icons in the modal, leaving the tile hidden.
  // Measure on the first frame after Motion hands the preview back to the tile.
  useLayoutEffect(() => {
    if (!pending || deferOpen || disabled) return
    const frame = window.requestAnimationFrame(() => present(pending))
    return () => window.cancelAnimationFrame(frame)
  }, [pending, deferOpen, disabled, present])
  const show = (shiftPointer = false) => {
    const target = targetRef.current
    if (disabled || !target) return
    const request = { target, shiftPointer }
    if (deferOpen) setSession(request)
    else present(request)
  }
  useFocusedMenuDismissal(session, targetRef, contentRef, close, menuId)
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    show(event.shiftKey)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    event.stopPropagation()
    show()
  }
  return {
    targetRef,
    setContent,
    restoreFocusRef,
    snapshot,
    open,
    close,
    onContextMenu,
    onKeyDown,
    menuId,
  }
}

function useFocusedMenuDismissal(
  session: MenuSession | null,
  targetRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
  close: (restoreFocus?: boolean) => void,
  menuId: string
) {
  useLayoutEffect(() => {
    if (!session) return
    const visual = 'visual' in session ? session.visual : null
    const dismiss = () => close()
    const isOwnedSubmenu = (target: EventTarget | null) =>
      (target as Element | null)
        ?.closest?.('[data-focused-menu-owner]')
        ?.getAttribute('data-focused-menu-owner') === menuId
    const isMenuContent = (target: EventTarget | null) =>
      contentRef.current?.contains(target as Node) || isOwnedSubmenu(target)
    const isOutside = (event: Event) =>
      visual &&
      !isFocusTargetInteraction(event, targetRef.current, visual) &&
      !isMenuContent(event.target)
    const consumeOutside = (event: Event) => {
      if (!isOutside(event)) return
      event.preventDefault()
      event.stopPropagation()
    }
    const dismissOutside = (event: Event) => {
      if (!isOutside(event)) return
      consumeOutside(event)
      close(true)
    }
    const handleScroll = (event: Event) => {
      if (!isMenuContent(event.target)) close()
    }
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Let Radix handle Escape for the active submenu.
      if (isOwnedSubmenu(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      close(!!visual)
    }
    // A pending request has no backdrop: let the next press reach its target.
    const onPress = visual ? consumeOutside : dismiss
    window.addEventListener('keydown', handleKey, true)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    document.addEventListener('scroll', handleScroll, true)
    document.addEventListener('pointerdown', onPress, true)
    document.addEventListener('click', dismissOutside, true)
    document.addEventListener('contextmenu', dismissOutside, true)
    document.addEventListener('wheel', consumeOutside, { capture: true, passive: false })
    return () => {
      window.removeEventListener('keydown', handleKey, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
      document.removeEventListener('scroll', handleScroll, true)
      document.removeEventListener('pointerdown', onPress, true)
      document.removeEventListener('click', dismissOutside, true)
      document.removeEventListener('contextmenu', dismissOutside, true)
      document.removeEventListener('wheel', consumeOutside, true)
    }
  }, [session, close, targetRef, contentRef, menuId])
}
