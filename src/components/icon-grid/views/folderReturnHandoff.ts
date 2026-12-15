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
  const flightMaterial = reduced ? null : (material.cloneNode(false) as HTMLElement)
  let landed = false
  const land = () => {
    tile.style.removeProperty('--folder-return-visibility')
    dialog.style.setProperty('opacity', '0')
    landed = true
  }
  if (flightMaterial) {
    tile.style.setProperty('--folder-return-visibility', 'hidden')
    host.appendChild(flightMaterial)
  } else {
    land()
  }
  return {
    update() {
      if (landed) return 1
      if (!shell.isConnected) return 0
      const style = view.getComputedStyle(shell)
      host.style.borderRadius = style.borderRadius
      if (style.transform !== 'none') {
        const matrix = new view.DOMMatrixReadOnly(style.transform)
        const remaining = Math.max(
          Math.abs(matrix.e),
          Math.abs(matrix.f),
          Math.abs(matrix.a - 1) * shell.offsetWidth,
          Math.abs(matrix.d - 1) * shell.offsetHeight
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
      flightMaterial?.remove()
      tile.style.removeProperty('--folder-return-visibility')
      dialog.style.removeProperty('opacity')
    },
  }
}
