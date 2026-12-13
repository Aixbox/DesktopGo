import { createArtworkCache, createArtworkImage } from '../../../lib/iconPreview'
import { getIconVisibleBounds } from '../domain/iconVisibleBounds'

const MAX_SIDE = 512

function renderRoundedIcon(image: HTMLImageElement): string | null {
  if (!image.naturalWidth || !image.naturalHeight) return null
  const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return null
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  const bounds = getIconVisibleBounds(data, canvas.width, canvas.height)
  if (!bounds) return null
  // Preserve padding and aspect ratio. Only remove pixels outside the rounded visible bounds.
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.beginPath()
  context.roundRect(
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    Math.min(bounds.width, bounds.height) / 4
  )
  context.clip()
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}

function decodeRoundedIcon(source: string): Promise<string | null> {
  return new Promise(resolve => {
    const image = createArtworkImage(source)
    const finish = (result: string | null) => {
      clearTimeout(timeout)
      image.onload = null
      image.onerror = null
      resolve(result)
    }
    const timeout = setTimeout(() => finish(null), 10000)
    image.onerror = () => finish(null)
    image.onload = () => {
      try {
        finish(renderRoundedIcon(image))
      } catch {
        finish(null)
      }
    }
    image.src = source
  })
}

export const {
  read: readCachedRoundedIcon,
  load: loadRoundedIcon,
  clear: clearRoundedIcons,
} = createArtworkCache(decodeRoundedIcon, 8 * 1024 * 1024)
