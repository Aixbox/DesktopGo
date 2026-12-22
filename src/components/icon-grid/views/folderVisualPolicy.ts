import type { TitleLineCount } from '../../../types'
import {
  getIconGridTitleHeight,
  ICON_GRID_TILE_PADDING_Y,
  ICON_GRID_TITLE_GAP,
} from '../../../types/index'
import type { FolderSize, GridSpan } from '../model'
import { MOTION_SPRING_EASING } from '../constants'

export const FOLDER_PREVIEW_PADDING = 4
export const FOLDER_PREVIEW_GAP = 2
export const FOLDER_PREVIEW_OUTER_EXPAND = 5
export const FOLDER_PREVIEW_EASING = MOTION_SPRING_EASING
export const FOLDER_PREVIEW_TOP_OFFSET = 12
export const FOLDER_MODAL_MAX_WIDTH = 620
export const FOLDER_MODAL_MAX_HEIGHT = 480
// The shell clips the card. Only its inset material paints the tint and samples the backdrop.
export const FOLDER_MODAL_SHELL_CLASS =
  'launchpad-folder-shell pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[inherit]'
export const FOLDER_MODAL_MATERIAL_CLASS =
  'launchpad-glass-panel-strong launchpad-material-surface absolute inset-0 rounded-[inherit]'
export const folderTileVisibilityClass = (open: boolean, active: boolean) =>
  open ? 'invisible' : active ? '[visibility:var(--folder-return-visibility,inherit)]' : ''
export const FOLDER_MODAL_TRANSITION_EASING = [0.22, 1, 0.36, 1] as const
// Shared layout elements need one visual duration. A physics-only spring settles
// large panel bounds later than small artwork bounds, leaving the frame and icons
// out of phase while the folder travels across the workspace. Keep the duration
// close to the ColorOS folder-open baseline rather than a fast modal tween.
export const FOLDER_SHARED_LAYOUT_TRANSITION = {
  type: 'spring',
  duration: 0.5,
  bounce: 0.08,
} as const
export const FOLDER_SURFACE_CLASS =
  'folder-icon-surface relative h-full w-full overflow-hidden rounded-[var(--radius-folder-surface)] border border-border/35 bg-background/42 shadow-[0_4px_12px_rgba(15,23,42,0.1)] backdrop-blur-lg dark:border-white/14 dark:bg-black/24 dark:shadow-[0_4px_12px_rgba(0,0,0,0.18)]'
export const DESKTOP_TILE_SURFACE_CLASS =
  'relative h-full w-full overflow-hidden bg-background/48 shadow-[0_6px_18px_rgba(15,23,42,0.12)] backdrop-blur-lg dark:bg-black/30 dark:shadow-[0_6px_18px_rgba(0,0,0,0.18)]'
export const DESKTOP_FOLDER_SURFACE_CLASS = `folder-icon-surface ${DESKTOP_TILE_SURFACE_CLASS} border border-border/45 dark:border-white/16`
export const DOCK_FOLDER_SURFACE_CLASS =
  'folder-icon-surface relative h-full w-full overflow-hidden border border-foreground/[0.12] bg-background/46 shadow-[inset_0_1px_0_rgba(255,255,255,0.34),inset_0_0_0_1px_rgba(15,23,42,0.03)] backdrop-blur-xl dark:border-white/14 dark:bg-black/24 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]'
export const DOCK_FOLDER_SURFACE_ACTIVE_CLASS =
  'folder-icon-surface-active border-foreground/[0.18] bg-background/62 ring-1 ring-foreground/[0.12] dark:border-white/28 dark:bg-black/34 dark:ring-white/[0.16]'

const clampNumber = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

/**
 * JS 侧计算的像素圆角必须走全局连续曲率补偿（corners.css 的 --ui-corner-radius-scale）。
 * 全局 `* { corner-shape: superellipse(2) }` 会作用于内联半径，但补偿缩放只存在于
 * CSS 变量里——绕过它会让同一半径的 45° 切入深度比正圆弧浅约 46%，文件夹磁贴因此显方。
 */
export const scaledRadius = (px: number): string =>
  `calc(var(--ui-corner-radius-scale, 1) * ${px}px)`

export const getDesktopFolderSurfaceRadius = (panelBase: number) =>
  Math.round(clampNumber(panelBase * 0.2, 16, 24))

const getDesktopSingleSlotPreviewInset = (panelBase: number) =>
  Math.round(clampNumber(panelBase * 0.06, 3, 5))

export const getFolderSharedLayoutId = (folderId: string) => `folder-shell-${folderId}`
export const getFolderHeaderSharedLayoutId = (folderId: string) => `folder-header-${folderId}`
export const getFolderCloseSharedLayoutId = (folderId: string) => `folder-close-${folderId}`
export const getFolderChildSharedLayoutId = (folderId: string, childKey: string) =>
  `folder-child-${folderId}-${childKey}`
export const getFolderChildLabelLayoutId = (artworkLayoutId: string) => `${artworkLayoutId}-label`
export const getFolderChildSelectionLayoutId = (artworkLayoutId: string) =>
  `${artworkLayoutId}-selection`
export const getFolderChildIndicatorLayoutId = (artworkLayoutId: string) =>
  `${artworkLayoutId}-running-indicator`

export interface DesktopFolderTileMetrics {
  footprintWidth: number
  footprintHeight: number
  bodyWidth: number
  bodyHeight: number
  singleSlotBodyExtent: number
  shapeWidth: number
  shapeHeight: number
  panelBase: number
  surfaceRadius: number
}

export interface DesktopSingleSlotFolderMetrics {
  bodyWidth: number
  bodyHeight: number
  surfaceSize: number
  surfaceRadius: number
  previewSize: number
  surfaceLeft: number
  surfaceTop: number
}

export const getDesktopFolderTileMetrics = ({
  span,
  slotWidth,
  slotHeight,
  gridGap,
  folderSize,
  titleLineCount = 'two',
  surfaceTitleLineCount = titleLineCount,
}: {
  span: GridSpan
  slotWidth: number
  slotHeight: number
  gridGap: number
  folderSize: FolderSize
  titleLineCount?: TitleLineCount
  surfaceTitleLineCount?: TitleLineCount
}): DesktopFolderTileMetrics => {
  const titleHeight = getIconGridTitleHeight(titleLineCount)
  const surfaceTitleHeight = getIconGridTitleHeight(surfaceTitleLineCount)
  const footprintWidth = span.cols * slotWidth + Math.max(0, span.cols - 1) * gridGap
  const footprintHeight = span.rows * slotHeight + Math.max(0, span.rows - 1) * gridGap
  const bodyWidth = Math.max(40, footprintWidth - ICON_GRID_TILE_PADDING_Y * 2)
  const bodyHeight = Math.max(
    32,
    footprintHeight - ICON_GRID_TILE_PADDING_Y * 2 - titleHeight - ICON_GRID_TITLE_GAP
  )
  const singleSlotBodyExtent = Math.max(
    32,
    slotHeight - ICON_GRID_TILE_PADDING_Y * 2 - titleHeight - ICON_GRID_TITLE_GAP
  )
  const surfaceBodyHeight = Math.max(
    32,
    footprintHeight - ICON_GRID_TILE_PADDING_Y * 2 - surfaceTitleHeight - ICON_GRID_TITLE_GAP
  )
  const surfaceSingleSlotBodyExtent = Math.max(
    32,
    slotHeight - ICON_GRID_TILE_PADDING_Y * 2 - surfaceTitleHeight - ICON_GRID_TITLE_GAP
  )
  const shapeWidth =
    folderSize === '1x2'
      ? Math.min(bodyWidth, surfaceSingleSlotBodyExtent)
      : folderSize === '2x2' || folderSize === '1x1'
        ? Math.min(bodyWidth, surfaceBodyHeight)
        : bodyWidth
  const shapeHeight =
    folderSize === '2x1'
      ? Math.min(surfaceBodyHeight, surfaceSingleSlotBodyExtent)
      : folderSize === '2x2' || folderSize === '1x1'
        ? shapeWidth
        : surfaceBodyHeight
  const panelBase = Math.max(32, Math.min(shapeWidth, shapeHeight))

  return {
    footprintWidth,
    footprintHeight,
    bodyWidth,
    bodyHeight,
    singleSlotBodyExtent,
    shapeWidth,
    shapeHeight,
    panelBase,
    surfaceRadius: getDesktopFolderSurfaceRadius(panelBase),
  }
}

export const getDesktopSingleSlotFolderMetrics = (
  tileWidth: number,
  tileHeight: number,
  titleLineCount: TitleLineCount = 'two'
): DesktopSingleSlotFolderMetrics => {
  const metrics = getDesktopFolderTileMetrics({
    span: { cols: 1, rows: 1 },
    slotWidth: tileWidth,
    slotHeight: tileHeight,
    gridGap: 0,
    folderSize: '1x1',
    titleLineCount,
    surfaceTitleLineCount: titleLineCount,
  })
  const previewInset = getDesktopSingleSlotPreviewInset(metrics.panelBase)
  const previewSize = Math.max(24, metrics.shapeWidth - previewInset * 2)

  return {
    bodyWidth: metrics.bodyWidth,
    bodyHeight: metrics.bodyHeight,
    surfaceSize: metrics.shapeWidth,
    surfaceRadius: metrics.surfaceRadius,
    previewSize,
    surfaceLeft: (tileWidth - metrics.shapeWidth) / 2,
    surfaceTop:
      ICON_GRID_TILE_PADDING_Y + Math.max(0, (metrics.bodyHeight - metrics.shapeHeight) / 2),
  }
}

export const getFolderPreviewSlotSize = (imgSize: number): number =>
  Math.max(8, Math.floor((imgSize - FOLDER_PREVIEW_PADDING * 2 - FOLDER_PREVIEW_GAP) / 2))

export const getFolderPreviewSlotSizeForGrid = (
  imgSize: number,
  columns: number,
  rows: number
): number => {
  const safeColumns = Math.max(1, Math.floor(columns))
  const safeRows = Math.max(1, Math.floor(rows))
  const availableWidth =
    imgSize - FOLDER_PREVIEW_PADDING * 2 - FOLDER_PREVIEW_GAP * Math.max(0, safeColumns - 1)
  const availableHeight =
    imgSize - FOLDER_PREVIEW_PADDING * 2 - FOLDER_PREVIEW_GAP * Math.max(0, safeRows - 1)
  return Math.max(6, Math.floor(Math.min(availableWidth / safeColumns, availableHeight / safeRows)))
}

export const getFolderPreviewFrameSize = (imgSize: number): number =>
  imgSize + FOLDER_PREVIEW_OUTER_EXPAND * 2

export {
  FOLDER_PREVIEW_ICON_FALLBACK_SCALE,
  FOLDER_PREVIEW_ICON_SCALE,
  FOLDER_STACKED_PREVIEW_GAP,
  FOLDER_STACKED_PREVIEW_PADDING,
  getFolderPreviewArtworkSize,
  getFolderStackedPreviewMetrics,
} from '../domain/folderPreviewMetrics'
