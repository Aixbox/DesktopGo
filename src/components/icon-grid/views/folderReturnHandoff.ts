/** One material node paints the return flight and the resting tile. Its Motion
 * parent stays in the grid for measurement; only the non-interactive leaf moves. */
export function beginFolderReturnHandoff(
  shell: HTMLElement,
  host: HTMLElement,
  dialog: HTMLElement,
  reduced: boolean
) {
  const tile = shell.parentElement
  const material = shell.querySelector<HTMLElement>(':scope > [data-folder-tile-material]')
  const view = shell.ownerDocument.defaultView
  if (!tile || !material || !view) return null
  const sibling = material.nextSibling
  const restore = () => {
    if (material.parentNode === host)
      shell.insertBefore(material, sibling?.parentNode === shell ? sibling : null)
  }
  let landed = false
  const land = () => {
    restore()
    tile.style.setProperty('--folder-return-tile-opacity', '1')
    dialog.style.setProperty('opacity', '0')
    landed = true
  }
  tile.style.setProperty('--folder-return-tile-opacity', '0')
  host.appendChild(material)
  if (reduced) land()
  return {
    update() {
      if (landed) return 1
      if (!shell.isConnected) return 0
      const style = view.getComputedStyle(shell)
      host.style.borderRadius = style.borderRadius
      if (style.transform !== 'none') {
        const m = new view.DOMMatrixReadOnly(style.transform)
        const remaining = Math.max(
          Math.abs(m.e),
          Math.abs(m.f),
          Math.abs(m.a - 1) * shell.offsetWidth,
          Math.abs(m.d - 1) * shell.offsetHeight
        )
        if (remaining > 0.25) {
          const distance = Math.max(8, Math.min(shell.offsetWidth, shell.offsetHeight) / 3)
          return Math.max(0, 1 - remaining / distance)
        }
      }
      land()
      return 1
    },
    dispose() {
      restore()
      tile.style.removeProperty('--folder-return-tile-opacity')
      dialog.style.removeProperty('opacity')
    },
  }
}
