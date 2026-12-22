export function focusLaunchpadSearchInput(
  input: HTMLInputElement | null,
  surface: HTMLElement | null,
  modalOpen: boolean
): boolean {
  if (!input || !surface || modalOpen) return false
  input.focus({ preventScroll: true })
  return document.activeElement === input
}
