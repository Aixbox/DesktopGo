import { useTransform } from 'framer-motion'
import { getIconGridTitleTop, ICON_GRID_TILE_PADDING_Y, type TitleLineCount } from '../../../types'
import { scaledRadius, type DesktopFolderTileMetrics } from '../views/folderVisualPolicy'
import { useFolderResizeMotion } from './useFolderResizeMotion'

const EMPTY_GEOMETRY: DesktopFolderTileMetrics = {
  footprintWidth: 0,
  footprintHeight: 0,
  bodyWidth: 0,
  bodyHeight: 0,
  singleSlotBodyExtent: 0,
  shapeWidth: 0,
  shapeHeight: 0,
  panelBase: 0,
  surfaceRadius: 0,
}

/** Surface, artwork, title and handle share a single animation clock, including retargets. */
export function useIconTileMotion(
  metrics: DesktopFolderTileMetrics | undefined,
  artworkSize: number,
  reducedMotion: boolean,
  titleLineCount: TitleLineCount
) {
  const display = useFolderResizeMotion(metrics ?? EMPTY_GEOMETRY, reducedMotion, artworkSize)
  const width = useTransform(display, m => m.shapeWidth)
  const height = useTransform(display, m => m.shapeHeight)
  const translate = useTransform(
    display,
    m =>
      `${(m.footprintWidth - m.shapeWidth) / 2}px ${ICON_GRID_TILE_PADDING_Y + (m.bodyHeight - m.shapeHeight) / 2}px`
  )
  const borderRadius = useTransform(display, m => scaledRadius(m.surfaceRadius))
  const titleTop = useTransform(display, m =>
    getIconGridTitleTop(m.footprintHeight, titleLineCount)
  )
  const titleWidth = useTransform(display, m => m.footprintWidth)
  const foregroundSize = useTransform(display, m => m.artworkSize ?? m.shapeWidth)
  const indicatorY = useTransform(
    display,
    m => ICON_GRID_TILE_PADDING_Y + (m.bodyHeight + m.shapeHeight) / 2
  )
  return {
    display,
    width,
    height,
    translate,
    borderRadius,
    titleTop,
    titleWidth,
    foregroundSize,
    indicatorY,
  }
}
