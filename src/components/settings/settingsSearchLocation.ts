const FOCUSABLE =
  'button, input:not([type="file"]):not([type="hidden"]), textarea, select, a[href], [role="slider"], [tabindex="0"]'

export function locateSetting(container: HTMLElement, id: string, fallbackId?: string) {
  let highlighted: HTMLElement | null = null
  let highlightTimer = 0
  const find = (targetId: string) =>
    container.querySelector<HTMLElement>(`[data-setting-id="${targetId}"]`)

  const reveal = () => {
    const target = find(id) ?? (fallbackId ? find(fallbackId) : null)
    if (!target) return false

    highlighted = target
    target.classList.add('settings-search-highlight')
    window.clearTimeout(highlightTimer)
    highlightTimer = window.setTimeout(() => {
      target.classList.remove('settings-search-highlight')
    }, 1800)
    // Keep the AI sub-navigation visible when locating a whole view, even on a long report.
    if (id === 'ai-usage' || id === 'ai-web') container.scrollTop = 0
    else target.scrollIntoView({ block: 'start' })
    const controls = [target, ...target.querySelectorAll<HTMLElement>(FOCUSABLE)]
    const control = controls.find(
      element =>
        element.matches(FOCUSABLE) &&
        !element.matches(':disabled, [aria-disabled="true"], [tabindex="-1"], [readonly]') &&
        element.getClientRects().length > 0
    )
    if (!control && !target.hasAttribute('tabindex')) target.tabIndex = -1
    ;(control ?? target).focus({ preventScroll: true })
    return true
  }

  const observer = new MutationObserver(() => {
    if (reveal()) observer.disconnect()
  })
  if (!reveal()) observer.observe(container, { childList: true, subtree: true })

  return () => {
    observer.disconnect()
    window.clearTimeout(highlightTimer)
    highlighted?.classList.remove('settings-search-highlight')
  }
}
