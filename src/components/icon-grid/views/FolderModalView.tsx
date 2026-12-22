import {
  AnimatePresence,
  cancelFrame,
  frame,
  motion,
  useIsPresent,
  useReducedMotion,
} from 'framer-motion'
import { Settings as SettingsIcon } from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { Icon } from '../../Icon'
import { DRAG_HOLE_ID } from '../domain/slots'
import type { FolderItem, IconItem } from '../model'
import { getClosedFolderPreviewLayout } from './folderPreviewPolicy'
import { mountFolderReturnArtwork } from './folderReturnArtwork'
import { beginFolderReturnHandoff } from './folderReturnHandoff'
import {
  FOLDER_MODAL_TRANSITION_EASING,
  FOLDER_SHARED_LAYOUT_TRANSITION,
  getFolderChildSharedLayoutId,
  getFolderCloseSharedLayoutId,
  getFolderSharedLayoutId,
  getFolderHeaderSharedLayoutId,
} from './folderVisualPolicy'
import { Input } from '@/components/ui/input'
import { NativeScrollArea } from '@/components/ui/native-scroll-area'
import { translate, useI18n } from '@/lib/i18n'

const headerButtonClass =
  'absolute top-0 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-background/72 text-foreground/75 transition-colors hover:bg-background/92 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 dark:bg-white/15 dark:text-white/80 dark:hover:bg-white/25 dark:hover:text-white'

interface FolderModalViewProps {
  openFolder: FolderItem | null
  previewInDock?: boolean
  onExitComplete: () => void
  dragContext: 'outer' | 'folder' | null
  selectionMode: boolean
  selectedSet: Set<string>
  hiddenItemIds: Set<string>
  onToggleSelectIcon: (key: string) => void
  folderPanelRef: RefObject<HTMLDivElement | null>
  folderGridContainerRef: RefObject<HTMLDivElement | null>
  folderGridRef: RefObject<HTMLDivElement | null>
  folderColumns: number
  folderItemWidth: number
  folderItemHeight: number
  folderRenderOrder: Array<string | null>
  folderItemById: Map<string, IconItem>
  bindFolderTileRef: (id: string, node: HTMLDivElement | null) => void
  onBackdropClose: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPanelPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPanelClick: (event: ReactMouseEvent<HTMLDivElement>) => void
  onClose: () => void
  onManageHiddenIcons?: () => void
  onRenameFolder?: (folderId: string, name: string) => void
  launchOnly?: boolean
  emptyContent?: ReactNode
  onActivateIcon: (icon: IconItem) => void
  onFolderTilePointerDown: (
    event: ReactPointerEvent<HTMLDivElement>,
    folderId: string,
    itemId: string
  ) => void
  onTileClickCapture: (event: ReactMouseEvent<HTMLDivElement>) => void
  maxModalWidth: number
  maxModalHeight: number
}

// The exiting tree releases both pointer and keyboard interaction immediately.
function FolderModalPresence(props: ComponentProps<typeof motion.div>) {
  const isPresent = useIsPresent()
  return (
    <motion.div
      {...props}
      data-folder-exiting={!isPresent || undefined}
      inert={!isPresent}
      aria-hidden={!isPresent || undefined}
      style={{ pointerEvents: isPresent ? 'auto' : 'none' }}
    />
  )
}

// Project only the material shell. Content artwork owns its own shared flight,
// in viewport coordinates, without an additional scale from the panel ancestor.
function FolderModalPanel({
  layoutId,
  transition,
  clipContentDuringMotion = false,
  children,
  ...props
}: Omit<ComponentProps<typeof motion.div>, 'children'> & {
  children: ReactNode
  clipContentDuringMotion?: boolean
}) {
  const isPresent = useIsPresent()
  const reducedMotion = useReducedMotion()
  const [settled, setSettled] = useState(!layoutId)
  const shellRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const returnSurfaceRef = useRef<HTMLDivElement>(null)
  const returnMaterialRef = useRef<HTMLDivElement>(null)
  const returnArtworkRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const shell = shellRef.current
    const content = contentRef.current
    const panel = shell?.parentElement
    const surface = returnSurfaceRef.current
    if (
      !shell ||
      !panel ||
      !content ||
      (isPresent && (!clipContentDuringMotion || reducedMotion || settled))
    ) {
      return
    }

    const grid = panel.closest('[data-edge-paging-viewport]')
    const destination =
      !isPresent && grid
        ? Array.from(grid.querySelectorAll<HTMLElement>('[data-folder-return-shell]')).find(
            node => node.dataset.folderReturnShell === layoutId
          )
        : undefined
    const artwork =
      surface && destination?.parentElement && returnArtworkRef.current && !reducedMotion
        ? mountFolderReturnArtwork(returnArtworkRef.current, content, destination.parentElement)
        : null
    const dialog = panel.closest<HTMLElement>('[role="dialog"]')
    const handoff =
      returnMaterialRef.current && destination && dialog
        ? beginFolderReturnHandoff(destination, returnMaterialRef.current, dialog, !!reducedMotion)
        : null
    const paint = (bounds: DOMRect, firstFrame = false, landing = 0) => {
      if (surface) {
        const box = panel.getBoundingClientRect()
        if (!box.width || !box.height) return
        const sx = panel.offsetWidth / box.width
        const sy = panel.offsetHeight / box.height
        surface.style.transform = `translate(${(bounds.left - box.left) * sx}px, ${(bounds.top - box.top) * sy}px)`
        surface.style.width = `${bounds.width * sx}px`
        surface.style.height = `${bounds.height * sy}px`
        artwork?.paint(bounds, firstFrame, landing)
      }
      if (clipContentDuringMotion) {
        const box = content.getBoundingClientRect()
        if (!box.height) return
        const localScale = content.offsetHeight / box.height
        const top = (bounds.top - box.top) * localScale
        const bottom = (box.bottom - bounds.bottom) * localScale
        content.style.clipPath = `inset(${top}px -100vw ${bottom}px -100vw)`
      }
    }
    // Begin at the last modal frame, including when opening was interrupted.
    paint(shell.getBoundingClientRect(), true)
    const sync = () => {
      paint(
        (destination?.isConnected ? destination : shell).getBoundingClientRect(),
        false,
        handoff?.update() ?? 0
      )
    }
    if (!reducedMotion) frame.postRender(sync, true)
    return () => {
      cancelFrame(sync)
      handoff?.dispose()
      artwork?.dispose()
      content.style.clipPath = ''
    }
  }, [clipContentDuringMotion, isPresent, layoutId, reducedMotion, settled])

  const material = (
    <div className="launchpad-glass-panel-strong launchpad-material-surface absolute inset-0 rounded-[inherit]" />
  )

  return (
    <motion.div
      {...props}
      data-folder-content-clip={clipContentDuringMotion ? 'true' : undefined}
      data-folder-motion={!isPresent ? 'closing' : settled || reducedMotion ? 'open' : 'opening'}
    >
      <motion.div
        aria-hidden="true"
        layoutId={layoutId}
        layoutCrossfade={false}
        transition={transition}
        onLayoutAnimationStart={() => setSettled(false)}
        onLayoutAnimationComplete={() => setSettled(true)}
        ref={shellRef}
        className="launchpad-folder-shell pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[inherit]"
        style={{ borderRadius: props.style?.borderRadius }}
      >
        {isPresent ? material : null}
      </motion.div>
      <div
        data-folder-exit-content
        className="relative z-10"
        ref={contentRef}
        style={{ pointerEvents: isPresent ? undefined : 'none' }}
      >
        {children}
      </div>
      {!isPresent && (
        <div
          ref={returnSurfaceRef}
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 z-0 h-full w-full rounded-[inherit]"
        >
          <div
            ref={returnMaterialRef}
            className="folder-return-material absolute inset-0 rounded-[inherit]"
          >
            {material}
          </div>
          <div
            ref={returnArtworkRef}
            className="absolute inset-0"
            style={{ clipPath: 'inset(0 -100vw)' }}
          />
        </div>
      )}
    </motion.div>
  )
}

export function FolderModalView({
  openFolder,
  previewInDock = false,
  onExitComplete,
  dragContext,
  selectionMode,
  selectedSet,
  hiddenItemIds,
  onToggleSelectIcon,
  folderPanelRef,
  folderGridContainerRef,
  folderGridRef,
  folderColumns,
  folderItemWidth,
  folderItemHeight,
  folderRenderOrder,
  folderItemById,
  bindFolderTileRef,
  onBackdropClose,
  onPanelPointerDown,
  onPanelClick,
  onClose,
  onManageHiddenIcons,
  onRenameFolder,
  launchOnly = false,
  emptyContent,
  onActivateIcon,
  onFolderTilePointerDown,
  onTileClickCapture,
  maxModalWidth,
  maxModalHeight,
}: FolderModalViewProps) {
  useI18n()

  const prefersReducedMotion = useReducedMotion()
  const layoutTransition = prefersReducedMotion ? { duration: 0 } : FOLDER_SHARED_LAYOUT_TRANSITION
  const backdropTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.32, ease: FOLDER_MODAL_TRANSITION_EASING }
  const clearBackdrop = {
    '--folder-backdrop-blur': '0px',
    '--folder-backdrop-saturation': '100%',
    opacity: 0,
  }
  const blurredBackdrop = {
    '--folder-backdrop-blur': '18px',
    '--folder-backdrop-saturation': '135%',
    opacity: 1,
  }
  const sharedLayoutId =
    openFolder && !launchOnly ? getFolderSharedLayoutId(openFolder.id) : undefined

  const [editing, setEditing] = useState(false)
  const [editName, setEditName] = useState('')
  const isEditingRef = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const modalRootRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const openFolderIdRef = useRef<string | undefined>(undefined)
  const openFolderId = openFolder?.id
  const folderTileSourceRef = useRef(new Map<string, string>())
  const folderEntries = folderRenderOrder
  const previewCount = openFolder
    ? getClosedFolderPreviewLayout(openFolder.size, openFolder.children.length).visibleIconCount
    : 0
  // Dock always previews four icons, regardless of the desktop folder's size.
  const visiblePreviewCount = launchOnly ? 0 : previewInDock ? 4 : previewCount
  const visiblePreviewKeys = new Set(
    openFolder?.children.slice(0, visiblePreviewCount).map(child => child.key)
  )
  const folderItemCount = folderRenderOrder.filter(
    entry => entry !== null && entry !== DRAG_HOLE_ID
  ).length

  useEffect(() => {
    openFolderIdRef.current = openFolderId
  }, [openFolderId])

  useEffect(() => {
    if (!openFolderId) return
    const frame = window.requestAnimationFrame(() => {
      folderGridContainerRef.current?.scrollTo({ top: 0, behavior: 'auto' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [folderGridContainerRef, openFolderId])

  const restorePreviousFocus = useCallback(() => {
    const active = document.activeElement
    if (
      previousFocusRef.current?.isConnected &&
      (active === document.body ||
        !(active instanceof HTMLElement) ||
        active.closest('[data-folder-modal]'))
    ) {
      previousFocusRef.current.focus({ preventScroll: true })
    }
    previousFocusRef.current = null
  }, [])

  useEffect(() => {
    if (!openFolderId) return

    previousFocusRef.current ??= document.activeElement as HTMLElement | null
    const focusFrame = window.requestAnimationFrame(() => {
      modalRootRef.current?.focus({ preventScroll: true })
    })

    return () => {
      window.cancelAnimationFrame(focusFrame)
    }
  }, [folderPanelRef, openFolderId])

  useEffect(
    () => () => {
      restorePreviousFocus()
    },
    [restorePreviousFocus]
  )

  const handleModalKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return

    const focusable = modalRootRef.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
    )
    if (!focusable?.length) {
      event.preventDefault()
      modalRootRef.current?.focus({ preventScroll: true })
      return
    }

    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const activeElement = document.activeElement
    const focusIsOutsideSequence =
      !(activeElement instanceof HTMLElement) || !Array.from(focusable).includes(activeElement)

    if (event.shiftKey && (activeElement === first || focusIsOutsideSequence)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && (activeElement === last || focusIsOutsideSequence)) {
      event.preventDefault()
      first.focus()
    }
  }

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [editing])

  const commitRename = () => {
    if (!openFolder || !isEditingRef.current) return
    isEditingRef.current = false
    const trimmed = editName.trim()
    if (trimmed && trimmed !== openFolder.name) {
      onRenameFolder?.(openFolder.id, trimmed)
    }
    setEditing(false)
  }

  const cancelRename = () => {
    isEditingRef.current = false
    setEditing(false)
  }

  const GRID_GAP = 8 // gap-2
  const PANEL_PADDING = 20 // p-5
  const handleFolderGridKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
      const active = document.activeElement
      if (!(active instanceof HTMLElement) || !folderGridContainerRef.current?.contains(active)) {
        return
      }

      const tile = active.closest<HTMLElement>('[data-folder-rank]')
      if (!tile) return
      const currentRank = Number(tile.dataset.folderRank)
      if (!Number.isInteger(currentRank) || currentRank < 0) return

      const delta =
        event.key === 'ArrowLeft'
          ? -1
          : event.key === 'ArrowRight'
            ? 1
            : event.key === 'ArrowUp'
              ? -folderColumns
              : folderColumns
      const direction = Math.sign(delta)
      let candidateRank = currentRank + delta
      const maxRank = Math.max(0, folderEntries.length - 1)
      let nextTile: HTMLElement | null = null
      while (candidateRank >= 0 && candidateRank <= maxRank) {
        nextTile = folderGridContainerRef.current.querySelector<HTMLElement>(
          `[data-folder-rank="${candidateRank}"] button`
        )
        if (nextTile) break
        candidateRank += direction
      }
      if (!nextTile) return

      event.preventDefault()
      nextTile.focus({ preventScroll: true })
      nextTile.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    },
    [folderColumns, folderEntries.length, folderGridContainerRef]
  )

  const fittedGridWidth = folderColumns * folderItemWidth + (folderColumns - 1) * GRID_GAP
  const fittedPanelWidth = fittedGridWidth + PANEL_PADDING * 2
  const panelWidth = Math.min(fittedPanelWidth, maxModalWidth, window.innerWidth * 0.92)
  const folderViewportMaxHeight = Math.max(
    0,
    Math.min(window.innerHeight * 0.8, maxModalHeight) - 48
  )
  const folderRowCount = Math.ceil(folderEntries.length / Math.max(1, folderColumns))
  const folderGridContentHeight =
    folderRowCount * folderItemHeight + Math.max(0, folderRowCount - 1) * GRID_GAP
  const folderScrolls = folderGridContentHeight > folderViewportMaxHeight
  const scrollPanelHeight = folderViewportMaxHeight + PANEL_PADDING * 2

  return (
    <>
      <motion.div
        aria-hidden="true"
        className="launchpad-overlay-backdrop pointer-events-none absolute inset-0 z-[45]"
        initial={clearBackdrop}
        animate={openFolder ? blurredBackdrop : clearBackdrop}
        transition={backdropTransition}
      />
      <AnimatePresence
        initial={false}
        onExitComplete={() => {
          onExitComplete()
          if (!openFolderIdRef.current) restorePreviousFocus()
        }}
      >
        {openFolder ? (
          <FolderModalPresence
            key={openFolder.id}
            data-folder-modal="true"
            className="absolute inset-0 z-[45] flex items-center justify-center"
            onPointerDown={onBackdropClose}
            onClick={event => {
              event.stopPropagation()
            }}
            onKeyDown={handleModalKeyDown}
          >
            {/* Wrapper for title + close + panel */}
            <div
              ref={node => {
                modalRootRef.current = node
                return () => {
                  if (modalRootRef.current === node) modalRootRef.current = null
                }
              }}
              role="dialog"
              aria-modal="true"
              aria-label={openFolder.name}
              tabIndex={-1}
              className="relative flex flex-col items-center focus:outline-none"
            >
              {/* The header row tracks the panel; each shared control keeps fixed bounds. */}
              <div
                className="relative mb-2 flex h-8 shrink-0 items-center justify-center"
                style={{ width: `${panelWidth}px` }}
                onPointerDown={e => e.stopPropagation()}
              >
                {/* Remounting this shared node after editing replays the flight from the tile. */}
                <motion.span
                  data-folder-modal-header
                  layoutId={getFolderHeaderSharedLayoutId(openFolder.id)}
                  layoutCrossfade
                  transition={layoutTransition}
                  className="pointer-events-none z-10 flex h-8 w-[240px] shrink-0 items-center justify-center"
                  style={onManageHiddenIcons ? { maxWidth: 'calc(100% - 10rem)' } : undefined}
                >
                  {!onRenameFolder ? (
                    <span className="launchpad-wallpaper-text truncate text-sm font-medium">
                      {openFolder.name}
                    </span>
                  ) : editing ? (
                    <Input
                      ref={inputRef}
                      type="text"
                      value={editName}
                      onChange={event => setEditName(event.target.value)}
                      maxLength={64}
                      onBlur={commitRename}
                      onKeyDown={event => {
                        if (event.key !== 'Enter' && event.key !== 'Escape') return
                        event.stopPropagation()
                        if (event.nativeEvent.isComposing) return
                        event.preventDefault()
                        if (event.key === 'Enter') commitRename()
                        else cancelRename()
                      }}
                      className="pointer-events-auto h-auto w-auto max-w-[240px] border-border/55 bg-background/78 py-1 text-center font-medium text-foreground shadow-sm backdrop-blur-sm focus-visible:border-ring/70 focus-visible:ring-ring/20 dark:border-white/25 dark:bg-black/50 dark:text-white/90 dark:focus-visible:border-white/40 dark:focus-visible:ring-white/10"
                      style={{ minWidth: '80px' }}
                    />
                  ) : (
                    <button
                      type="button"
                      aria-label={translate('重命名文件夹 {name}', { name: openFolder.name })}
                      className="launchpad-wallpaper-text pointer-events-auto block max-w-full truncate rounded-md px-3 py-1 text-center text-[12px] font-medium leading-[13px] text-foreground/90 transition-colors hover:bg-accent/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/45 dark:text-white/90 dark:hover:bg-white/10"
                      title={openFolder.name}
                      onClick={() => {
                        isEditingRef.current = true
                        setEditName(openFolder.name)
                        setEditing(true)
                      }}
                      onPointerDown={e => e.stopPropagation()}
                    >
                      {openFolder.name}
                    </button>
                  )}
                </motion.span>
                {onManageHiddenIcons && (
                  <motion.button
                    type="button"
                    aria-label={translate('管理隐藏图标')}
                    title={translate('管理隐藏图标')}
                    layout="position"
                    transition={layoutTransition}
                    className={`${headerButtonClass} right-10`}
                    onClick={event => {
                      event.stopPropagation()
                      onManageHiddenIcons()
                    }}
                  >
                    <SettingsIcon className="size-4" aria-hidden="true" />
                  </motion.button>
                )}
                <motion.button
                  type="button"
                  aria-label={translate('关闭文件夹')}
                  layoutId={getFolderCloseSharedLayoutId(openFolder.id)}
                  layout="position"
                  layoutCrossfade
                  transition={layoutTransition}
                  className={`${headerButtonClass} right-0`}
                  onClick={e => {
                    e.stopPropagation()
                    onClose()
                  }}
                  onPointerDown={e => e.stopPropagation()}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                    className="h-3 w-3"
                  >
                    <path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.75.75 0 1 1 1.06 1.06L9.06 8l3.22 3.22a.75.75 0 1 1-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 1 1-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z" />
                  </svg>
                </motion.button>
              </div>

              <FolderModalPanel
                layoutId={sharedLayoutId}
                transition={layoutTransition}
                clipContentDuringMotion={folderScrolls}
                data-icon
                ref={node => {
                  folderPanelRef.current = node
                  return () => {
                    if (folderPanelRef.current === node) folderPanelRef.current = null
                  }
                }}
                className={`launchpad-folder-panel relative px-5 ${folderScrolls ? 'py-0' : 'py-5'}`}
                style={{
                  width: `${panelWidth}px`,
                  maxHeight: `min(80vh, ${maxModalHeight}px)`,
                  ...(folderScrolls ? { height: `${scrollPanelHeight}px` } : {}),
                  borderRadius:
                    32 *
                    parseFloat(
                      getComputedStyle(document.documentElement).getPropertyValue(
                        '--ui-corner-radius-scale'
                      ) || '1'
                    ),
                }}
                onPointerDown={onPanelPointerDown}
                onClick={onPanelClick}
              >
                <div
                  className={`folder-modal-contents relative flex max-h-full flex-col ${
                    folderScrolls ? 'h-full' : ''
                  }`}
                >
                  <p className="sr-only" aria-live="polite">
                    {translate('文件夹共 {count} 项，可滚动浏览', { count: folderItemCount })}
                  </p>
                  <div
                    className={`folder-modal-viewport ${
                      folderScrolls ? 'folder-modal-viewport-scrollable' : ''
                    }`}
                    style={{
                      height: folderScrolls ? `${scrollPanelHeight}px` : undefined,
                      maxHeight: folderScrolls
                        ? `${scrollPanelHeight}px`
                        : `calc(min(80vh, ${maxModalHeight}px) - 48px)`,
                    }}
                  >
                    <NativeScrollArea asChild>
                      <motion.div
                        layoutScroll
                        ref={node => {
                          folderGridContainerRef.current = node
                          return () => {
                            if (folderGridContainerRef.current === node)
                              folderGridContainerRef.current = null
                          }
                        }}
                        data-folder-scrollable={folderScrolls ? 'true' : undefined}
                        className="folder-modal-scroll -mr-5 overflow-x-hidden overflow-y-auto"
                        style={{
                          height: '100%',
                          maxHeight: '100%',
                        }}
                        onKeyDown={handleFolderGridKeyDown}
                      >
                        <div
                          ref={node => {
                            folderGridRef.current = node
                            return () => {
                              if (folderGridRef.current === node) folderGridRef.current = null
                            }
                          }}
                          className={`grid content-start justify-items-center gap-2 ${
                            folderScrolls ? 'py-5' : ''
                          }`}
                          style={{
                            gridTemplateColumns: `repeat(${Math.max(1, folderColumns)}, ${folderItemWidth}px)`,
                          }}
                        >
                          {folderEntries.length === 0 && emptyContent}
                          {folderEntries.map((entry, index) => {
                            if (entry === null || entry === DRAG_HOLE_ID) {
                              const showDropSlot =
                                entry === DRAG_HOLE_ID && dragContext === 'folder'
                              return (
                                <div
                                  key={`folder-${showDropSlot ? 'drop' : 'empty'}-${index}`}
                                  data-folder-grid-item
                                  className={`h-full w-full rounded-icon-tile ${
                                    showDropSlot
                                      ? 'border border-border/60 bg-background/35 dark:border-white/20 dark:bg-white/8'
                                      : 'border border-transparent bg-transparent'
                                  }`}
                                  style={{ minHeight: `${folderItemHeight}px` }}
                                  aria-hidden="true"
                                />
                              )
                            }

                            const item = folderItemById.get(entry)
                            if (!item) return null
                            const hiddenItem = hiddenItemIds.has(entry)

                            return (
                              <div
                                key={entry}
                                ref={node => {
                                  const sourceKey = `${openFolder.id}:${entry}`
                                  if (node) {
                                    folderTileSourceRef.current.set(entry, sourceKey)
                                    bindFolderTileRef(entry, node)
                                  } else if (folderTileSourceRef.current.get(entry) === sourceKey) {
                                    folderTileSourceRef.current.delete(entry)
                                    bindFolderTileRef(entry, null)
                                  }
                                }}
                                data-folder-grid-item
                                data-folder-preview-visible={
                                  visiblePreviewKeys.has(item.key) || undefined
                                }
                                data-folder-rank={index}
                                className={`relative touch-none ${
                                  hiddenItem ? 'pointer-events-none opacity-0' : 'opacity-100'
                                }`}
                                onPointerDown={event =>
                                  onFolderTilePointerDown(event, openFolder.id, entry)
                                }
                                onClickCapture={onTileClickCapture}
                                onClick={e => e.stopPropagation()}
                              >
                                <Icon
                                  artworkCrossfade={!visiblePreviewKeys.has(item.key)}
                                  artworkLayoutId={getFolderChildSharedLayoutId(
                                    openFolder.id,
                                    item.key
                                  )}
                                  icon={item.icon}
                                  selectionKey={item.key}
                                  selectionMode={selectionMode}
                                  selected={selectedSet.has(item.key)}
                                  onToggleSelect={onToggleSelectIcon}
                                  disableContextMenu={launchOnly}
                                  onActivate={() => onActivateIcon(item)}
                                />
                              </div>
                            )
                          })}
                        </div>
                      </motion.div>
                    </NativeScrollArea>
                  </div>
                </div>
              </FolderModalPanel>
            </div>
          </FolderModalPresence>
        ) : null}
      </AnimatePresence>
    </>
  )
}
