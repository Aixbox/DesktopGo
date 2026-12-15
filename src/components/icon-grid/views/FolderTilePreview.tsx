import { motion } from 'framer-motion'
import { AppWindow } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { translate } from '@/lib/i18n'
import { iconPreviewSize } from '../../../lib/iconPreview'
import type { RunningAppState } from '@/components/launchpad/runningAppStatusService'
import { RunningAppIndicator } from '@/components/launchpad/RunningAppIndicator'
import { useRunningAppState } from '@/components/launchpad/useRunningAppStates'
import type { FolderItem, IconItem } from '../model'
import {
  FOLDER_PREVIEW_ICON_FALLBACK_SCALE,
  FOLDER_PREVIEW_ICON_SCALE,
  getFolderPreviewArtworkSize,
} from '../domain/folderPreviewMetrics'
import {
  getFolderTilePreviewGeometry,
  type FolderTilePreviewSlot,
} from './folderTilePreviewGeometry'
import { FOLDER_RESIZE_REDUCED_TRANSITION, FOLDER_RESIZE_TRANSITION } from './folderResizeMotion'
import {
  FOLDER_SHARED_LAYOUT_TRANSITION,
  getFolderChildIndicatorLayoutId,
  getFolderChildSharedLayoutId,
  type DesktopFolderTileMetrics,
} from './folderVisualPolicy'
import { ICON_GRID_TILE_PADDING_Y } from '../../../types'
import { FolderChildPreviewAnchors } from './FolderChildPreviewAnchors'
import { FolderChildIndicatorAnchor } from './FolderChildIndicatorAnchor'

interface FolderTilePreviewProps {
  folder: FolderItem
  metrics: DesktopFolderTileMetrics
  rtl: boolean
  selectionMode: boolean
  reducedMotion: boolean
  sharedLayoutActive: boolean
  sharedLayoutSource?: boolean
  onOpenFolder: (id: string) => void
  onLaunchIcon: (path: string) => void
}

function PreviewArtwork({
  folderId,
  child,
  slot,
  reducedMotion,
  sharedLayoutSource,
  direct,
  runningState,
}: {
  folderId: string
  child: IconItem
  slot: FolderTilePreviewSlot
  reducedMotion: boolean
  sharedLayoutSource: boolean
  direct: boolean
  runningState: RunningAppState | undefined
}) {
  const image = child.icon.icon_base64
  const layoutId = sharedLayoutSource
    ? getFolderChildSharedLayoutId(folderId, child.key)
    : undefined
  const transition = reducedMotion ? { duration: 0 } : FOLDER_SHARED_LAYOUT_TRANSITION
  const artworkSize = getFolderPreviewArtworkSize(
    slot.size,
    image ? FOLDER_PREVIEW_ICON_SCALE : FOLDER_PREVIEW_ICON_FALLBACK_SCALE,
    slot.stacked ? 5 : image ? 20 : 16
  )
  // Shared bounds match the painted artwork; preview ancestors have no scale
  // or translation that could be reapplied at the end of a shared flight.
  return (
    <span
      className="pointer-events-none absolute flex items-center justify-center"
      style={{
        left: (slot.size - artworkSize) / 2,
        top: (slot.size - artworkSize) / 2,
        width: artworkSize,
        height: artworkSize,
      }}
    >
      {!slot.visible ? (
        <motion.span
          aria-hidden="true"
          data-folder-hidden-artwork-anchor
          layoutId={layoutId}
          data-folder-return-artwork={layoutId}
          layoutCrossfade
          transition={transition}
          className="h-full w-full"
          style={{ opacity: 0 }}
        />
      ) : image ? (
        <motion.img
          layoutId={layoutId}
          data-folder-return-artwork={layoutId}
          layoutCrossfade={sharedLayoutSource || undefined}
          transition={transition}
          src={slot.stacked ? iconPreviewSize(image, 64) : image}
          alt=""
          className="launchpad-icon-artwork h-full w-full object-contain"
          draggable={false}
        />
      ) : (
        <motion.span
          layoutId={layoutId}
          data-folder-return-artwork={layoutId}
          layoutCrossfade={sharedLayoutSource || undefined}
          transition={transition}
          className="h-full w-full text-foreground/55 dark:text-white/70"
        >
          <AppWindow className="h-full w-full" />
        </motion.span>
      )}
      <FolderChildPreviewAnchors
        artworkLayoutId={layoutId}
        artworkSize={artworkSize}
        hasImage={Boolean(image)}
        reducedMotion={reducedMotion}
      />
      {runningState ? (
        <RunningAppIndicator
          compact
          state={runningState}
          style={{ top: '100%' }}
          layoutId={layoutId ? getFolderChildIndicatorLayoutId(layoutId) : undefined}
          transition={layoutId ? transition : undefined}
        />
      ) : !direct && layoutId ? (
        <FolderChildIndicatorAnchor
          appId={child.icon.id}
          artworkLayoutId={layoutId}
          reducedMotion={reducedMotion}
        />
      ) : null}
    </span>
  )
}

function PreviewShortcut({
  appId,
  children,
  ...props
}: Omit<ComponentProps<typeof motion.button>, 'children'> & {
  appId?: string
  children: (state: RunningAppState | undefined) => ReactNode
}) {
  const state = useRunningAppState(appId)
  return (
    <motion.button
      {...props}
      aria-description={
        state ? translate(state === 'foreground' ? '前台运行' : '运行中') : undefined
      }
    >
      {children(state)}
    </motion.button>
  )
}

export function FolderTilePreview(props: FolderTilePreviewProps) {
  const { folder, metrics, rtl, reducedMotion, selectionMode, onOpenFolder, onLaunchIcon } = props
  const { icons, holders } = getFolderTilePreviewGeometry({
    folderSize: folder.size,
    childCount: folder.children.length,
    width: metrics.shapeWidth,
    height: metrics.shapeHeight,
    panelBase: metrics.panelBase,
    rtl,
  })
  const left = (metrics.footprintWidth - metrics.shapeWidth) / 2
  const top = ICON_GRID_TILE_PADDING_Y + (metrics.bodyHeight - metrics.shapeHeight) / 2
  const transition = reducedMotion ? FOLDER_RESIZE_REDUCED_TRANSITION : FOLDER_RESIZE_TRANSITION
  const position = (slot: FolderTilePreviewSlot) => ({
    left: left + slot.left,
    top: top + slot.top,
    width: slot.size,
    height: slot.size,
    // Invisible artwork owns its own opacity so its exiting modal copy can
    // continue painting while returning. Never hide the projection's ancestor.
    opacity: 1,
  })
  return (
    <motion.div
      data-item-focus-part
      className="pointer-events-none absolute inset-0 z-20"
      initial={false}
      transition={transition}
    >
      {holders.map((slot, index) => (
        <motion.span
          key={`holder-${index}`}
          aria-hidden="true"
          className="absolute rounded-icon-tile bg-foreground/[0.04] dark:bg-white/[0.06]"
          initial={false}
          animate={position(slot)}
          transition={transition}
        />
      ))}
      {icons.map((slot, index) => {
        const child = folder.children[index]
        // Every expanded folder exposes direct shortcuts; compact previews only open the folder.
        const direct = slot.visible && folder.size !== '1x1' && !slot.stacked
        return (
          <PreviewShortcut
            key={child.key}
            type="button"
            data-folder-preview-key={child.key}
            data-folder-preview-slot={slot.stacked ? 'stacked' : 'standard'}
            aria-hidden={!slot.visible}
            disabled={!slot.visible}
            aria-label={direct ? child.icon.name : folder.name}
            appId={direct ? child.icon.id : undefined}
            title={direct ? child.icon.name : folder.name}
            className="absolute border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45"
            style={{
              pointerEvents: slot.visible ? 'auto' : 'none',
            }}
            initial={false}
            animate={position(slot)}
            transition={transition}
            onPointerDown={event => {
              // Stacked miniatures open/drag the folder; only direct app shortcuts own the press.
              if (direct && !event.currentTarget.closest('[data-layout-preview]'))
                event.stopPropagation()
            }}
            onClick={event => {
              event.stopPropagation()
              if (direct && !selectionMode && !event.currentTarget.closest('[data-layout-preview]'))
                onLaunchIcon(child.icon.path)
              else onOpenFolder(folder.id)
            }}
          >
            {runningState => (
              <PreviewArtwork
                folderId={folder.id}
                child={child}
                slot={slot}
                reducedMotion={reducedMotion || !props.sharedLayoutActive}
                sharedLayoutSource={props.sharedLayoutSource ?? true}
                direct={direct}
                runningState={runningState}
              />
            )}
          </PreviewShortcut>
        )
      })}
    </motion.div>
  )
}
