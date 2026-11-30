import { motion } from 'framer-motion'
import { useIconStore } from '../../../stores/iconStore'
import { getIconGridTitleHeight, ICON_GRID_TITLE_GAP, ICON_SIZE_CONFIG } from '../../../types'
import { getFolderPreviewLabelBounds } from '../domain/folderPreviewMetrics'
import { FOLDER_SHARED_LAYOUT_TRANSITION, getFolderChildLabelLayoutId } from './folderVisualPolicy'

/** An invisible caption destination below the miniature, paired with the modal label. */
export function FolderChildLabelAnchor({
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
  if (!artworkLayoutId) return null
  const config = ICON_SIZE_CONFIG[iconSize]
  const bounds = getFolderPreviewLabelBounds({
    previewArtworkSize: artworkSize,
    imageSize: config.imgSize,
    artworkSize: hasImage ? config.imgSize : 32,
    labelWidth: config.containerWidth,
    labelHeight: getIconGridTitleHeight(titleLineCount),
    titleGap: ICON_GRID_TITLE_GAP,
  })
  return (
    <motion.span
      aria-hidden="true"
      data-folder-child-label-anchor
      layoutId={getFolderChildLabelLayoutId(artworkLayoutId)}
      layoutCrossfade
      transition={reducedMotion ? { duration: 0 } : FOLDER_SHARED_LAYOUT_TRANSITION}
      className="pointer-events-none absolute"
      style={{ ...bounds, opacity: 0 }}
    />
  )
}
