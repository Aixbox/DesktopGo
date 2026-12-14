import {
  motion,
  useReducedMotion,
  useTransform,
  type MotionValue,
  type Transition,
} from 'framer-motion'
import { getIconGridTitleTop, ICON_GRID_TILE_PADDING_Y } from '../../../types'
import type { FolderItem, FolderSize, GridSpan } from '../model'
import type { TitleLineCount } from '../../../types'
import { useFolderResizeMotion } from '../hooks/useFolderResizeMotion'
import {
  DESKTOP_FOLDER_SURFACE_CLASS,
  folderTileOpacity,
  FOLDER_SHARED_LAYOUT_TRANSITION,
  getFolderCloseSharedLayoutId,
  getFolderSharedLayoutId,
  getFolderHeaderSharedLayoutId,
  scaledRadius,
  type DesktopFolderTileMetrics,
} from './folderVisualPolicy'
import { FolderTilePreview } from './FolderTilePreview'
import { FolderResizeHandle } from './FolderResizeHandle'
import { FolderDropReceiver } from './FolderDropReceiver'
import { useItemMenuFocused } from '../../icons/focusedItemMenuContext'
import { getIconGridCaptionStyle, ICON_GRID_CAPTION_CLASS } from './iconGridCaption'

interface FolderTileContentsProps {
  folder: FolderItem
  metrics: DesktopFolderTileMetrics
  span: GridSpan
  slotWidth: number
  slotHeight: number
  gridGap: number
  titleLineCount: TitleLineCount
  folderPreview: boolean
  folderOpen: boolean
  sharedLayoutActive: boolean
  sharedLayoutSource?: boolean
  selectionMode: boolean
  rtl: boolean
  onOpenFolder: (id: string) => void
  onLaunchIcon: (path: string) => void
  onCommit: (size: FolderSize) => void
  onPreview: (size: FolderSize) => void
  onCancel: () => void
}

export function FolderTileContents(props: FolderTileContentsProps) {
  const { folder, metrics, folderPreview, folderOpen, selectionMode, rtl } = props
  const sharedLayoutSource = props.sharedLayoutSource ?? true
  const menuFocused = useItemMenuFocused()
  const reducedMotion = useReducedMotion() ?? false
  const projection =
    reducedMotion || !props.sharedLayoutActive ? { duration: 0 } : FOLDER_SHARED_LAYOUT_TRANSITION
  const display = useFolderResizeMotion(metrics, reducedMotion)
  const x = useTransform(display, m => (m.footprintWidth - m.shapeWidth) / 2)
  const y = useTransform(
    display,
    m => ICON_GRID_TILE_PADDING_Y + (m.bodyHeight - m.shapeHeight) / 2
  )
  const width = useTransform(display, m => m.shapeWidth)
  const height = useTransform(display, m => m.shapeHeight)
  const borderRadius = useTransform(display, m => scaledRadius(m.surfaceRadius))
  const closeLeft = useTransform(
    display,
    m => (m.footprintWidth - m.shapeWidth) / 2 + m.shapeWidth / 2 - 16
  )
  const closeTop = useTransform(
    display,
    m => ICON_GRID_TILE_PADDING_Y + (m.bodyHeight - m.shapeHeight) / 2 + m.shapeHeight / 2 - 16
  )
  return (
    <div
      className="folder-tile-body absolute left-0 top-0 cursor-pointer"
      style={{ width: metrics.footprintWidth, height: metrics.footprintHeight }}
      onClick={event => {
        event.stopPropagation()
        props.onOpenFolder(folder.id)
      }}
    >
      <div
        className="absolute inset-0 isolate"
        style={{
          opacity: sharedLayoutSource ? folderTileOpacity(folderOpen, props.sharedLayoutActive) : 1,
        }}
      >
        <FolderDropReceiver display={display} active={folderPreview} />
        <motion.div
          data-folder-body-hitbox
          data-folder-return-shell={
            sharedLayoutSource ? getFolderSharedLayoutId(folder.id) : undefined
          }
          // Motion registers shared destinations on mount, before a folder is clicked.
          layoutId={sharedLayoutSource ? getFolderSharedLayoutId(folder.id) : undefined}
          layoutCrossfade
          transition={projection}
          className="absolute left-0 top-0 z-10"
          // Keep the resting offset in layout coordinates, not in the transform
          // that Motion also uses to project the expanded panel back to this box.
          style={{ position: 'absolute', left: x, top: y, width, height, borderRadius }}
        >
          <div
            data-folder-tile-material
            aria-hidden="true"
            className={`${DESKTOP_FOLDER_SURFACE_CLASS} pointer-events-none ${
              folderOpen
                ? 'border-border/70 bg-background/72 shadow-[0_0_0_1px_rgba(15,23,42,0.06),0_10px_26px_rgba(15,23,42,0.14)] dark:border-white/40 dark:bg-black/40 dark:shadow-[0_0_0_1px_rgba(255,255,255,0.16),0_10px_26px_rgba(0,0,0,0.26)]'
                : ''
            }`}
            style={{ position: 'absolute', inset: 0, borderRadius: 'inherit' }}
          />
        </motion.div>
        <FolderTilePreview
          folder={folder}
          metrics={metrics}
          rtl={rtl}
          selectionMode={selectionMode}
          reducedMotion={reducedMotion}
          sharedLayoutActive={props.sharedLayoutActive}
          sharedLayoutSource={sharedLayoutSource}
          onOpenFolder={props.onOpenFolder}
          onLaunchIcon={props.onLaunchIcon}
        />
      </div>
      {/* Keep shared text/anchors outside the tile opacity layer so they can fly. */}
      <FolderTileTitle
        display={display}
        layoutId={sharedLayoutSource ? getFolderHeaderSharedLayoutId(folder.id) : undefined}
        transition={projection}
        name={folder.name}
        titleLineCount={props.titleLineCount}
      />
      {sharedLayoutSource ? (
        <motion.span
          aria-hidden="true"
          data-folder-close-anchor
          layoutId={getFolderCloseSharedLayoutId(folder.id)}
          layout="position"
          layoutCrossfade
          transition={projection}
          className="pointer-events-none absolute z-30"
          style={{
            left: closeLeft,
            top: closeTop,
            width: 32,
            height: 32,
            opacity: 0,
          }}
        />
      ) : null}
      <FolderResizeHandle
        visible={menuFocused && !folderPreview && !folderOpen}
        span={props.span}
        display={display}
        cellWidth={props.slotWidth}
        cellHeight={props.slotHeight}
        gridGap={props.gridGap}
        rtl={rtl}
        onCommit={props.onCommit}
        onPreview={props.onPreview}
        onCancel={props.onCancel}
      />
    </div>
  )
}

function FolderTileTitle({
  display,
  layoutId,
  transition,
  name,
  titleLineCount,
}: {
  display: MotionValue<DesktopFolderTileMetrics>
  layoutId?: string
  transition: Transition
  name: string
  titleLineCount: TitleLineCount
}) {
  const titleX = useTransform(display, m => (m.footprintWidth - 240) / 2)
  const titleTop = useTransform(display, m =>
    getIconGridTitleTop(m.footprintHeight, titleLineCount)
  )
  return (
    <motion.span
      // Both endpoints use the same fixed bounds; Motion only changes position.
      layoutId={layoutId}
      layoutCrossfade
      transition={transition}
      className="pointer-events-none absolute left-0 top-0 z-20 flex h-8 w-[240px] items-start justify-center"
      style={{ left: titleX, top: titleTop }}
    >
      <button
        type="button"
        aria-label={name}
        title={name}
        className="pointer-events-auto flex max-w-full items-start rounded-md border-0 px-3 py-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
      >
        <span
          className={`${ICON_GRID_CAPTION_CLASS} min-w-0`}
          style={getIconGridCaptionStyle(titleLineCount)}
        >
          {name}
        </span>
      </button>
    </motion.span>
  )
}
