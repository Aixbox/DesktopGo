function copyForReturn(node: HTMLElement) {
  const copy = node.cloneNode(true) as HTMLElement
  copy.removeAttribute('style') // The projection and its exit opacity belong to the original.
  copy.removeAttribute('data-folder-open-artwork')
  copy.removeAttribute('data-folder-return-artwork')
  copy.style.position = 'absolute'
  if (copy.hasAttribute('data-app-indicator')) {
    // Bounds already include centering and the compact margin. Let the shared
    // projection alone control the bar's width and position on each frame.
    copy.style.margin = '0'
    copy.style.right = 'auto'
    copy.style.transition = 'none'
  }
  return copy
}

/** Paint the visible return flight outside the inactive scroll viewport. Motion
 * still projects the measured destinations, including the hidden overflow slots. */
export function mountFolderReturnArtwork(layer: HTMLElement, content: HTMLElement, tile: Element) {
  const targets = new Map<string, HTMLElement>()
  for (const target of tile.querySelectorAll<HTMLElement>('[data-folder-return-artwork]')) {
    targets.set(target.dataset.folderReturnArtwork!, target)
  }
  const viewport = content.querySelector('.folder-modal-scroll')?.getBoundingClientRect()
  const flights: {
    copy: HTMLElement
    source?: HTMLElement
    target: HTMLElement
    initial: DOMRect
    landingSize: 'normal' | 'shrink' | 'grow'
  }[] = []
  const originals: HTMLElement[] = []
  for (const source of content.querySelectorAll<HTMLElement>('[data-folder-open-artwork]')) {
    const target = targets.get(source.dataset.folderOpenArtwork!)
    if (!target || source.closest('[data-folder-grid-item].opacity-0')) continue
    const initial = source.getBoundingClientRect()
    originals.push(source)
    if (viewport && (initial.bottom <= viewport.top || initial.top >= viewport.bottom)) continue
    targets.delete(source.dataset.folderOpenArtwork!)
    const preview = !target.hasAttribute('data-folder-hidden-artwork-anchor')
    const copy = copyForReturn(preview ? target : source)
    if (source.closest('[data-folder-preview-visible]')) copy.style.zIndex = '1'
    flights.push({ copy, source, target, initial, landingSize: preview ? 'normal' : 'shrink' })
  }
  // After scrolling, some actual preview slots have no visible modal counterpart.
  for (const target of targets.values()) {
    if (target.hasAttribute('data-folder-hidden-artwork-anchor')) continue
    const copy = copyForReturn(target)
    copy.style.zIndex = '1'
    flights.push({ copy, target, initial: target.getBoundingClientRect(), landingSize: 'grow' })
  }
  for (const { copy } of flights) layer.appendChild(copy)
  for (const source of originals) source.setAttribute('data-folder-return-original', '')

  return {
    paint(bounds: DOMRect, firstFrame: boolean, landing = 0) {
      if (!bounds.width || !bounds.height) return
      const rects = flights.map(({ initial, target, source }) =>
        firstFrame
          ? initial
          : (target.isConnected ? target : (source ?? target)).getBoundingClientRect()
      )
      flights.forEach(({ copy, landingSize }, index) => {
        const rect = rects[index]
        if (landingSize !== 'normal')
          copy.style.transform = `scale(${landingSize === 'grow' ? landing : 1 - landing})`
        copy.style.left = `${((rect.left - bounds.left) / bounds.width) * 100}%`
        copy.style.top = `${((rect.top - bounds.top) / bounds.height) * 100}%`
        copy.style.width = `${(rect.width / bounds.width) * 100}%`
        copy.style.height = `${(rect.height / bounds.height) * 100}%`
      })
    },
    dispose() {
      for (const { copy } of flights) copy.remove()
      for (const source of originals) source.removeAttribute('data-folder-return-original')
    },
  }
}
