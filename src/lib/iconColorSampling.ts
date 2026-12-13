import { createArtworkCache, createArtworkImage } from './iconPreview'
import { extractIconDominantColor } from './iconDominantColor'

const SAMPLE_SIZE = 32

function sampleIconColor(source: string): Promise<string | null> {
  return new Promise(resolve => {
    const image = createArtworkImage(source)
    const finish = (color: string | null) => {
      clearTimeout(timeout)
      image.onload = null
      image.onerror = null
      resolve(color)
    }
    const timeout = setTimeout(() => finish(null), 10000)
    image.onerror = () => finish(null)
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        const ratio = SAMPLE_SIZE / Math.max(image.naturalWidth, image.naturalHeight, 1)
        canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio))
        canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) return finish(null)
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        finish(
          extractIconDominantColor(context.getImageData(0, 0, canvas.width, canvas.height).data)
        )
      } catch {
        finish(null)
      }
    }
    image.src = source
  })
}

export const {
  read: readCachedIconColor,
  load: loadIconColor,
  clear: clearIconColors,
} = createArtworkCache(sampleIconColor, 2 * 1024 * 1024)
