import { motion } from 'framer-motion'
import { useIconStore } from '../../../stores/iconStore'
import {
  getIconGridTitleHeight,
  ICON_GRID_TILE_PADDING_Y,
  ICON_GRID_TITLE_GAP,
  ICON_SIZE_CONFIG,
} from '../../../types'
import { getFolderPreviewLabelBounds } from '../domain/folderPreviewMetrics'
import {
  FOLDER_SHARED_LAYOUT_TRANSITION,
  getFolderChildLabelLayoutId,
  getFolderChildSelectionLayoutId,
} from './folderVisualPolicy'
import { ICON_SELECTION_BADGE_BOUNDS } from './iconTileMetrics'

export function FolderChildPreviewAnchors({
  artworkLayoutId,
  artworkSize,
  hasImage,
  reducedMotion,
}: {
  artworkLayoutId: string | undefined
  artworkSize: number
  hasImage: boolean
  reducedMotion: boolean
}) {
  const iconSize = useIconStore(state => state.iconSize)
  const titleLineCount = useIconStore(state => state.titleLineCount)
  const selectionMode = useIconStore(state => state.selectionMode)
  if (!artworkLayoutId) return null
  const config = ICON_SIZE_CONFIG[iconSize]
  const fullSize = hasImage ? config.imgSize : 32
  const scale = artworkSize / fullSize
  const badge = ICON_SELECTION_BADGE_BOUNDS
  const transition = reducedMotion ? { duration: 0 } : FOLDER_SHARED_LAYOUT_TRANSITION
  const bounds = getFolderPreviewLabelBounds({
    previewArtworkSize: artworkSize,
    imageSize: config.imgSize,
    artworkSize: fullSize,
    labelWidth: config.containerWidth,
    labelHeight: getIconGridTitleHeight(titleLineCount),
    titleGap: ICON_GRID_TITLE_GAP,
  })
  return (
    <>
      <motion.span
        aria-hidden="true"
        data-folder-child-label-anchor
        layoutId={getFolderChildLabelLayoutId(artworkLayoutId)}
        layoutCrossfade
        transition={transition}
        className="pointer-events-none absolute"
        style={{ ...bounds, opacity: 0 }}
      />
      {selectionMode ? (
        <motion.span
          aria-hidden="true"
          layoutId={getFolderChildSelectionLayoutId(artworkLayoutId)}
          layoutCrossfade
          transition={transition}
          className="pointer-events-none absolute"
          style={{
            right: (badge.right + (fullSize - config.containerWidth) / 2) * scale,
            top: (badge.top - ICON_GRID_TILE_PADDING_Y + (fullSize - config.imgSize) / 2) * scale,
            width: badge.width * scale,
            height: badge.height * scale,
            opacity: 0,
          }}
        />
      ) : null}
    </>
  )
}
