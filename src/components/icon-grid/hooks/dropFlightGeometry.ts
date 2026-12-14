import type { DesktopIcon } from '../../../types'
import type { GridDropLanding } from '../state/types'
import { resolveUnscaledGridRect } from './gridMotionGeometry'
import { readCurrentTranslate } from './reorderMotion'
import {
  FOLDER_PREVIEW_ICON_FALLBACK_SCALE,
  FOLDER_PREVIEW_ICON_SCALE,
  getFolderPreviewArtworkSize,
} from '../domain/folderPreviewMetrics'

/** The rendered preview owns the incoming child's destination for every folder size. */
export function resolveFolderCreateFlightTarget(
  tileNode: HTMLElement | undefined,
  icon: DesktopIcon
) {
  const slot = tileNode?.querySelector<HTMLElement>('[data-folder-create-drop-slot]')
  if (!slot) return null
  const rect = resolveUnscaledGridRect(slot)
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    size: getFolderPreviewArtworkSize(
      rect.width,
      icon.icon_base64 ? FOLDER_PREVIEW_ICON_SCALE : FOLDER_PREVIEW_ICON_FALLBACK_SCALE,
      icon.icon_base64 ? 20 : 16
    ),
  }
}

export function resolveDropLandingPose(tile: HTMLElement, landing: GridDropLanding) {
  const box = tile.getBoundingClientRect()
  if (!box.width || !box.height || !tile.offsetWidth) return null
  const surface = tile.querySelector<HTMLElement>('[data-folder-visual-body], .icon-image')
  const artwork = surface?.getBoundingClientRect() ?? box
  const centerX = artwork.left + artwork.width / 2
  const centerY = artwork.top + artwork.height / 2
  const scale = box.width / tile.offsetWidth
  const translation = readCurrentTranslate(tile)
  return {
    deltaX: (landing.pointerX - centerX) / scale + translation.x,
    deltaY: (landing.pointerY - centerY) / scale + translation.y,
    transformOrigin: `${(centerX - box.left) / scale}px ${(centerY - box.top) / scale}px`,
    scale,
  }
}
