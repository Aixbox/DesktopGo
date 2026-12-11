import { useLayoutEffect, type RefObject } from 'react'

export function useAddIconDialogFocus(targetInputRef: RefObject<HTMLInputElement | null>) {
  useLayoutEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    // Focus before an import conflict can open its native modal in a passive effect.
    targetInputRef.current?.focus()

    return () => {
      document.body.style.overflow = previousOverflow
      window.requestAnimationFrame(() => previousFocus?.focus())
    }
  }, [targetInputRef])
}
