import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
} from 'react'
import type { GridItem, HotseatEntry, HoverZone } from '../model'
import type { FolderLayoutProfile } from '../domain/folderLayout'
import { areSlotsEqual } from '../domain/slots'
import {
  buildFolderAutoOpenOrder,
  canExitFolderThroughMask,
  FOLDER_AUTO_OPEN_DWELL_MS,
  FOLDER_EXIT_DWELL_MS,
  isFolderAutoOpenIntentValid,
  isPointOutsideFolderContent,
} from '../domain/folderPolicy'
import { useGridDragLifecycle } from './useGridDragLifecycle'
import { useEdgeAutoPaging } from './useEdgeAutoPaging'
import { useDragDropCommit } from './useDragDropCommit'
import { activateDragPointerCapture, releaseDragPointerCapture } from './dragPointerCapture'
import { usePagedDragGeometryController } from './usePagedDragGeometryController'
import { usePagedDragMoveProcessor } from './usePagedDragMoveProcessor'
import { useTopLevelDwellEvasion } from './useTopLevelDwellEvasion'
import { usePagedDragStarter } from './usePagedDragStarter'
import { clearOuterInteractionForPageSwitch } from '../state/dragMachine'
import {
  collectElementCenters as collectCenters,
  hasRenderableDragStateChanged,
  resolveItemById,
} from '../domain/dragWorkflowShared'
import type { DragState, FolderDropFlight, MultiDropFlightItem, PendingDrag } from '../state/types'
import type { DropImpactEvent } from '../state/types'
import { resolveOuterDropImpactTarget } from '../views/dropImpactMotion'
import { captureDragOriginFocus, restoreDragOriginFocus } from './dragFocus'
import { measureDragFrame } from '../domain/layoutPerformance'
import {
  usePagedKeyboardDragWorkflow,
  type PagedKeyboardDragWorkflowResult,
} from './usePagedKeyboardDragWorkflow'

interface DragWorkflowConfig {
  gridGap: number
  dragLongPressMs: number
  dragPendingMoveTolerance: number
  evasionRearmDistance: number
  evasionCooldownMs: number
  evasionDwellMs: number
  reorderAnimationMs: number
}

interface IconConfigLike {
  imgSize: number
}

interface UseIconGridDragWorkflowParams {
  config: DragWorkflowConfig
  selectionMode: boolean
  selectedIconKeys: string[]
  unselectIcons: (keys: string[]) => void
  iconConfig: IconConfigLike
  columns: number
  rows: number
  itemWidth: number
  itemHeight: number
  folderColumns: number
  folderItemWidth: number
  folderItemHeight: number
  folderLayoutProfile?: FolderLayoutProfile
  itemById: Map<string, GridItem>
  containerRef: MutableRefObject<HTMLDivElement | null>
  gridRef: MutableRefObject<HTMLDivElement | null>
  folderPanelRef: MutableRefObject<HTMLDivElement | null>
  folderGridRef: MutableRefObject<HTMLDivElement | null>
  onBeforeOuterPreviewChange?: () => void
  onOpenFolder?: (folderId: string) => void
  dockContainerRef: MutableRefObject<HTMLDivElement | null>
  dockGridRef: MutableRefObject<HTMLDivElement | null>
  tileRefs: MutableRefObject<Map<string, HTMLDivElement>>
  folderTileRefs: MutableRefObject<Map<string, HTMLDivElement>>
  dockSlotRefs: MutableRefObject<Map<number, HTMLDivElement>>
  dockItemRefs: MutableRefObject<Map<string, HTMLDivElement>>
  itemsRef: MutableRefObject<GridItem[]>
  setItems: Dispatch<SetStateAction<GridItem[]>>
  outerSlotsRef: MutableRefObject<Array<string | null>>
  dockKeysRef: MutableRefObject<Array<string | null>>
  hotseatEntriesRef: MutableRefObject<HotseatEntry[] | undefined>
  setOuterSlots: Dispatch<SetStateAction<Array<string | null>>>
  setDockKeys: Dispatch<SetStateAction<Array<string | null>>>
  setHotseatEntries: Dispatch<SetStateAction<HotseatEntry[] | undefined>>
  currentPageRef: MutableRefObject<number>
  setCurrentPage: Dispatch<SetStateAction<number>>
  pageSizeRef: MutableRefObject<number>
  pageCount: number
  openFolderId: string | null
  setOpenFolderId: Dispatch<SetStateAction<string | null>>
}

interface UseIconGridDragWorkflowResult {
  keyboard: PagedKeyboardDragWorkflowResult
  dragState: DragState | null
  dragRef: MutableRefObject<DragState | null>
  dragPointerRef: MutableRefObject<{ pointerX: number; pointerY: number } | null>
  folderDropFlight: FolderDropFlight | null
  multiDropFlight: MultiDropFlightItem[] | null
  dropImpact: DropImpactEvent | null
  folderPreviewFreezeTargetId: string | null
  folderCreateTransitionTargetId: string | null
  hiddenOuterItemIds: string[]
  frozenOuterOrder: Array<string | null> | null
  handleTilePointerDown: (event: ReactPointerEvent<HTMLDivElement>, itemId: string) => void
  hasPendingDragOut: (pointerId: number) => boolean
  handleFolderTilePointerDown: (
    event: ReactPointerEvent<HTMLDivElement>,
    folderId: string,
    itemId: string
  ) => void
  handleDockItemPointerDown: (event: ReactPointerEvent<HTMLDivElement>, itemId: string) => void
  handleTileClickCapture: (event: ReactMouseEvent<HTMLDivElement>) => void
  clearEdgeSwitchTimer: () => void
  clearOuterDragInteractionForPageSwitch: () => void
  syncDockDragPreview: () => void
  edgePaging: import('./useEdgeAutoPaging').EdgePagingControl
}

export function useIconGridDragWorkflow({
  config,
  selectionMode,
  selectedIconKeys,
  unselectIcons,
  iconConfig,
  columns,
  rows,
  itemWidth,
  itemHeight,
  folderColumns,
  folderItemWidth,
  folderItemHeight,
  folderLayoutProfile,
  itemById,
  containerRef,
  gridRef,
  folderPanelRef,
  folderGridRef,
  onBeforeOuterPreviewChange,
  onOpenFolder,
  dockContainerRef,
  dockGridRef,
  tileRefs,
  folderTileRefs,
  dockSlotRefs,
  dockItemRefs,
  itemsRef,
  setItems,
  outerSlotsRef,
  dockKeysRef,
  hotseatEntriesRef,
  setOuterSlots,
  setDockKeys,
  setHotseatEntries,
  currentPageRef,
  setCurrentPage,
  pageSizeRef,
  pageCount,
  openFolderId,
  setOpenFolderId,
}: UseIconGridDragWorkflowParams): UseIconGridDragWorkflowResult {
  const selectedIconKeySet = new Set(selectedIconKeys)
  const pendingRef = useRef<PendingDrag | null>(null)
  const dragOriginFocusRef = useRef<HTMLElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const beginDragFnRef = useRef<(pending: PendingDrag, x: number, y: number) => void>(
    () => undefined
  )
  const onDragMoveFnRef = useRef<(pointerId: number, x: number, y: number) => void>(() => undefined)
  const flushDragMoveFnRef = useRef<(pointerId: number, x: number, y: number) => void>(
    () => undefined
  )
  const finishDragFnRef = useRef<(pointerId: number) => void>(() => undefined)
  const clearPendingFnRef = useRef<() => void>(() => undefined)
  const abortPendingFnRef = useRef<(pointerId: number) => void>(() => undefined)
  const cancelDragFnRef = useRef<(pointerId: number) => void>(() => undefined)
  const timerRef = useRef<number | null>(null)
  const outerDwellTimerRef = useRef<number | null>(null)
  const outerDwellIntentRef = useRef<{
    targetId: string
    targetIndex: number | null
    zone: HoverZone
  } | null>(null)
  const folderAutoOpenTimerRef = useRef<number | null>(null)
  const folderAutoOpenTargetIdRef = useRef<string | null>(null)
  const folderExitTimerRef = useRef<number | null>(null)
  const dragStartedInFolderRef = useRef(false)
  const enteredFolderContentRef = useRef(false)
  const suppressClickUntilRef = useRef(0)
  const dragMoveRafRef = useRef<number | null>(null)
  const queuedDragMoveRef = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  const dragPointerRef = useRef<{ pointerX: number; pointerY: number } | null>(null)
  const renderedDragStateRef = useRef<DragState | null>(null)
  const pendingPointerCaptureTargetRef = useRef<HTMLElement | null>(null)
  const dragPointerCaptureTargetRef = useRef<HTMLElement | null>(null)

  const [dragState, setDragState] = useState<DragState | null>(null)
  const [dropImpact, setDropImpact] = useState<DropImpactEvent | null>(null)
  const dropImpactSequenceRef = useRef(0)
  useEffect(() => {
    renderedDragStateRef.current = dragState
  }, [dragState])

  const { clearEdgeSwitchTimer, maybeHandleOuterEdgeSwitch, edgePaging } = useEdgeAutoPaging({
    disabled: openFolderId !== null,
    itemWidth,
    gridGap: config.gridGap,
    prepare: () => {
      clearOuterDragInteractionForPageSwitch()
      clearFolderAutoOpenTimer()
    },
    recheck: drag => scheduleDragMove(drag.pointerId, drag.pointerX, drag.pointerY),
    containerRef,
    dragRef,
    setDragState,
    currentPageRef,
    setCurrentPage,
    pageSizeRef,
  })

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  const clearPending = () => {
    const pendingPointerId = pendingRef.current?.pointerId
    pendingRef.current = null
    pendingPointerCaptureTargetRef.current = releaseDragPointerCapture(
      pendingPointerCaptureTargetRef.current,
      pendingPointerId
    )
    clearTimer()
    clearOuterDwellTimer()
    clearEdgeSwitchTimer()
  }

  const clearOuterDwellTimer = () => {
    if (outerDwellTimerRef.current !== null) {
      window.clearTimeout(outerDwellTimerRef.current)
      outerDwellTimerRef.current = null
    }
    outerDwellIntentRef.current = null
  }

  const clearFolderAutoOpenTimer = () => {
    if (folderAutoOpenTimerRef.current !== null) {
      window.clearTimeout(folderAutoOpenTimerRef.current)
      folderAutoOpenTimerRef.current = null
    }
    folderAutoOpenTargetIdRef.current = null
  }

  const clearFolderExitTimer = () => {
    if (folderExitTimerRef.current !== null) {
      window.clearTimeout(folderExitTimerRef.current)
      folderExitTimerRef.current = null
    }
  }

  const cancelQueuedDragMove = () => {
    queuedDragMoveRef.current = null
    if (dragMoveRafRef.current !== null) {
      cancelAnimationFrame(dragMoveRafRef.current)
      dragMoveRafRef.current = null
    }
  }

  const syncRawDragPointer = (pointerId: number, x: number, y: number) => {
    if (dragRef.current?.pointerId !== pointerId) return
    if (dragPointerRef.current) {
      dragPointerRef.current.pointerX = x
      dragPointerRef.current.pointerY = y
      return
    }
    dragPointerRef.current = { pointerX: x, pointerY: y }
  }

  const syncDragRuntime = (next: DragState | null) => {
    if (
      folderAutoOpenTargetIdRef.current &&
      (next?.context !== 'outer' ||
        next.hoverZone !== 'center' ||
        next.folderPreviewTargetId !== folderAutoOpenTargetIdRef.current)
    ) {
      clearFolderAutoOpenTimer()
    }
    if (next?.context !== 'folder') {
      clearFolderExitTimer()
    }
    dragRef.current = next
    if (!next) {
      dragStartedInFolderRef.current = false
      enteredFolderContentRef.current = false
      dragPointerRef.current = null
      return
    }

    if (dragPointerRef.current) {
      dragPointerRef.current.pointerX = next.pointerX
      dragPointerRef.current.pointerY = next.pointerY
      return
    }

    dragPointerRef.current = { pointerX: next.pointerX, pointerY: next.pointerY }
  }
  const captureOuterPreviewBeforeChange = (previous: DragState | null, next: DragState | null) => {
    if (!onBeforeOuterPreviewChange) return
    const previousIsOuter = previous?.context === 'outer'
    const nextIsOuter = next?.context === 'outer'
    if (!previousIsOuter && !nextIsOuter) return
    if (
      previousIsOuter &&
      nextIsOuter &&
      previous &&
      next &&
      areSlotsEqual(previous.workingOrder, next.workingOrder)
    ) {
      return
    }
    onBeforeOuterPreviewChange()
  }

  const commitDragState: Dispatch<SetStateAction<DragState | null>> = update => {
    const previous = dragRef.current
    const next = typeof update === 'function' ? update(previous) : update
    captureOuterPreviewBeforeChange(previous, next)
    syncDragRuntime(next)
    renderedDragStateRef.current = next
    setDragState(next)
  }
  const publishMoveDragState = (next: DragState | null) => {
    syncDragRuntime(next)
    if (!hasRenderableDragStateChanged(renderedDragStateRef.current, next, 'paged')) return
    captureOuterPreviewBeforeChange(renderedDragStateRef.current, next)
    renderedDragStateRef.current = next
    setDragState(next)
  }

  const {
    resolveOuterItemsForLayout,
    resolveDockItemOrder,
    isDraggingFromDock,
    seedMissingOuterDragCenters,
    resolveTopLevelOrder,
    resolveTopLevelContextAtPoint,
    findHitByContext,
    resolveNearestSlotIndexByContext,
    resolveRawOuterCellIndex,
    resolveNearestDropOrderByContext,
    resolveCandidateAnchorIndexByContext,
    findTopLevelMaxOverlapHit,
    resolveTopLevelOverlapPreviewIndex,
    tryApplyTopLevelEvasion,
  } = usePagedDragGeometryController({
    gridGap: config.gridGap,
    evasionCooldownMs: config.evasionCooldownMs,
    columns,
    rows,
    itemWidth,
    itemHeight,
    folderColumns,
    folderItemWidth,
    folderItemHeight,
    iconImageSize: iconConfig.imgSize,
    gridRef,
    folderGridRef,
    dockContainerRef,
    dockGridRef,
    tileRefs,
    dockSlotRefs,
    dockItemRefs,
    itemById,
    itemsRef,
    outerSlotsRef,
    dockKeysRef,
    currentPageRef,
    pageSizeRef,
  })

  const triggerTopLevelDwellEvasion = useTopLevelDwellEvasion({
    dragRef,
    itemsRef,
    itemById,
    isDraggingFromDock,
    findTopLevelMaxOverlapHit,
    resolveCandidateAnchorIndexByContext,
    resolveNearestSlotIndexByContext,
    resolveRawOuterCellIndex,
    resolveTopLevelOverlapPreviewIndex,
    tryApplyTopLevelEvasion,
    publishMoveDragState,
  })

  const {
    folderDropFlight,
    multiDropFlight,
    folderPreviewFreezeTargetId,
    folderCreateTransitionTargetId,
    hiddenOuterItemIds,
    frozenOuterOrder,
    resetDropVisuals,
    commitIntoExistingFolderForAutoOpen,
    finishDrag,
  } = useDragDropCommit({
    reorderAnimationMs: config.reorderAnimationMs,
    iconConfig,
    columns,
    folderLayoutProfile,
    pageSizeRef,
    tileRefs,
    itemsRef,
    outerSlotsRef,
    dockKeysRef,
    hotseatEntriesRef,
    setItems,
    setOuterSlots,
    setDockKeys,
    setHotseatEntries,
    dragRef,
    setDragState: commitDragState,
    clearEdgeSwitchTimer,
    resolveNearestDropOrderByContext,
    resolveNearestSlotIndexByContext,
  })

  const openExistingFolderDuringDrag = (expectedTargetId: string) => {
    const latest = dragRef.current
    if (
      !latest ||
      !isFolderAutoOpenIntentValid({
        context: latest.context,
        draggingCount: latest.draggingIds.length,
        draggingKind: latest.draggingItem.kind,
        folderPreviewTargetId: latest.folderPreviewTargetId,
        hoverTargetId: latest.hoverTargetId,
        hoverZone: latest.hoverZone,
        expectedTargetId,
      })
    ) {
      return
    }

    const target = resolveItemById(itemById, itemsRef.current, expectedTargetId)
    if (!target || target.kind !== 'folder') return

    const pointer = dragPointerRef.current
    const validationState = pointer
      ? { ...latest, pointerX: pointer.pointerX, pointerY: pointer.pointerY }
      : latest
    const currentOverlap = findTopLevelMaxOverlapHit(validationState)
    if (
      !currentOverlap ||
      currentOverlap.targetId !== expectedTargetId ||
      currentOverlap.zone !== 'center'
    ) {
      return
    }

    const nextChildren = commitIntoExistingFolderForAutoOpen(latest, expectedTargetId)
    if (!nextChildren) return
    const nextWorkingOrder = buildFolderAutoOpenOrder(
      nextChildren.map(child => child.key),
      latest.draggingId
    )
    if (!nextWorkingOrder) return

    clearOuterDwellTimer()
    clearFolderAutoOpenTimer()
    clearEdgeSwitchTimer()
    dragPointerCaptureTargetRef.current = releaseDragPointerCapture(
      dragPointerCaptureTargetRef.current,
      latest.pointerId
    )
    dragPointerCaptureTargetRef.current = activateDragPointerCapture(
      containerRef.current,
      latest.pointerId
    )
    if (onOpenFolder) onOpenFolder(target.id)
    else setOpenFolderId(target.id)
    dragStartedInFolderRef.current = false
    enteredFolderContentRef.current = false

    commitDragState({
      ...latest,
      context: 'folder',
      sourceFolderId: target.id,
      workingOrder: nextWorkingOrder,
      sourceSlotIndex: null,
      previewSlotIndex: null,
      dockPreviewIndex: null,
      hoverTargetId: null,
      hoverTargetIndex: null,
      lastReorderCellIndex: null,
      hoverZone: null,
      hoverIou: 0,
      centerStartedAt: null,
      dwellStartedAt: null,
      folderPreviewTargetId: null,
      lastEvasionSignature: null,
      lastEvasionTriggerPointer: null,
      lastEvasionAt: null,
      evasionBaseOrder: null,
      initialCenters: {
        ...collectCenters(folderTileRefs.current),
        [latest.draggingId]: { x: latest.pointerX, y: latest.pointerY },
      },
    })
  }

  const scheduleFolderAutoOpen = (targetFolderId: string) => {
    const current = dragRef.current
    const target = resolveItemById(itemById, itemsRef.current, targetFolderId)
    if (
      !current ||
      current.context !== 'outer' ||
      current.draggingIds.length !== 1 ||
      current.draggingItem.kind !== 'icon' ||
      !target ||
      target.kind !== 'folder'
    ) {
      clearFolderAutoOpenTimer()
      return
    }
    if (
      folderAutoOpenTimerRef.current !== null &&
      folderAutoOpenTargetIdRef.current === targetFolderId
    ) {
      return
    }

    clearFolderAutoOpenTimer()
    folderAutoOpenTargetIdRef.current = targetFolderId
    folderAutoOpenTimerRef.current = window.setTimeout(() => {
      const expectedTargetId = folderAutoOpenTargetIdRef.current
      folderAutoOpenTimerRef.current = null
      folderAutoOpenTargetIdRef.current = null
      if (expectedTargetId) openExistingFolderDuringDrag(expectedTargetId)
    }, FOLDER_AUTO_OPEN_DWELL_MS)
  }

  const moveDragToTopLevelContext = (
    state: DragState,
    context: 'outer' | 'dock',
    x: number,
    y: number
  ): DragState => {
    if (state.context === 'folder' && state.draggingItem.kind !== 'icon') {
      return { ...state, pointerX: x, pointerY: y }
    }
    if (state.context === 'folder') {
      clearFolderExitTimer()
      setOpenFolderId(null)
    }

    const nextOrder = resolveTopLevelOrder(context)
    const sourceIndex = nextOrder.indexOf(state.draggingId)
    const workingOrder = [...nextOrder]
    if (sourceIndex >= 0) {
      workingOrder[sourceIndex] = null
    }
    const initialCenters = collectCenters(
      context === 'dock' ? dockItemRefs.current : tileRefs.current
    )
    state.draggingIds.forEach(id => {
      if (!initialCenters[id] && state.initialCenters[id]) {
        initialCenters[id] = state.initialCenters[id]
      }
    })
    initialCenters[state.draggingId] = { x, y }
    if (context === 'outer' && state.draggingIds.length > 1) {
      seedMissingOuterDragCenters({
        initialCenters,
        draggingIds: state.draggingIds,
        sourceOrder: nextOrder,
        leadId: state.draggingId,
        fallbackX: x,
        fallbackY: y,
      })
    }

    const nextState: DragState = {
      ...state,
      context,
      pointerX: x,
      pointerY: y,
      workingOrder,
      sourceSlotIndex: sourceIndex >= 0 ? sourceIndex : null,
      previewSlotIndex: null,
      dockPreviewIndex: null,
      hoverTargetId: null,
      hoverTargetIndex: null,
      lastReorderCellIndex: null,
      hoverZone: null,
      hoverIou: 0,
      centerStartedAt: null,
      dwellStartedAt: null,
      folderPreviewTargetId: null,
      lastEvasionSignature: null,
      lastEvasionTriggerPointer: null,
      lastEvasionAt: null,
      evasionBaseOrder: null,
      // 换容器时以目标容器的 canonical order 建立新的工作顺序。
      initialCenters,
    }
    const previewSlotIndex = resolveNearestSlotIndexByContext(nextState, { allowOutside: true })
    return {
      ...nextState,
      previewSlotIndex,
      dockPreviewIndex: context === 'dock' ? previewSlotIndex : null,
    }
  }

  const scheduleFolderExit = () => {
    if (
      !canExitFolderThroughMask({
        dragStartedInFolder: dragStartedInFolderRef.current,
        enteredFolderContent: enteredFolderContentRef.current,
      })
    ) {
      clearFolderExitTimer()
      return
    }
    if (folderExitTimerRef.current !== null) return

    folderExitTimerRef.current = window.setTimeout(() => {
      folderExitTimerRef.current = null
      const latest = dragRef.current
      const pointer = dragPointerRef.current
      const panel = folderPanelRef.current
      if (!latest || latest.context !== 'folder' || !pointer || !panel) return

      const panelRect = panel.getBoundingClientRect()
      if (
        !canExitFolderThroughMask({
          dragStartedInFolder: dragStartedInFolderRef.current,
          enteredFolderContent: enteredFolderContentRef.current,
        }) ||
        !isPointOutsideFolderContent({ x: pointer.pointerX, y: pointer.pointerY }, panelRect)
      ) {
        return
      }

      commitDragState(
        moveDragToTopLevelContext(
          { ...latest, pointerX: pointer.pointerX, pointerY: pointer.pointerY },
          resolveTopLevelContextAtPoint(pointer.pointerX, pointer.pointerY),
          pointer.pointerX,
          pointer.pointerY
        )
      )
    }, FOLDER_EXIT_DWELL_MS)
  }

  const beginDrag = usePagedDragStarter({
    columns,
    iconImageSize: iconConfig.imgSize,
    selectionMode,
    selectedIconKeys: selectedIconKeySet,
    openFolderId,
    itemById,
    itemsRef,
    outerSlotsRef,
    pageSizeRef,
    tileRefs,
    folderTileRefs,
    dockItemRefs,
    pendingPointerCaptureTargetRef,
    dragPointerCaptureTargetRef,
    dragStartedInFolderRef,
    enteredFolderContentRef,
    setOuterSlots,
    setOpenFolderId,
    clearTimer,
    clearOuterDwellTimer,
    clearFolderAutoOpenTimer,
    clearFolderExitTimer,
    clearPending,
    resetDropVisuals,
    resolveDockItemOrder,
    resolveOuterItemsForLayout,
    resolveTopLevelOrder,
    seedMissingOuterDragCenters,
    moveDragToTopLevelContext,
    commitDragState,
  })

  const processDragMove = usePagedDragMoveProcessor({
    evasionRearmDistance: config.evasionRearmDistance,
    evasionCooldownMs: config.evasionCooldownMs,
    evasionDwellMs: config.evasionDwellMs,
    dragRef,
    folderPanelRef,
    enteredFolderContentRef,
    itemsRef,
    itemById,
    outerDwellIntentRef,
    outerDwellTimerRef,
    scheduleFolderExit,
    clearFolderExitTimer,
    clearOuterDwellTimer,
    resolveTopLevelContextAtPoint,
    moveDragToTopLevelContext,
    maybeHandleOuterEdgeSwitch,
    clearEdgeSwitchTimer,
    resolveNearestSlotIndexByContext,
    resolveRawOuterCellIndex,
    resolveCandidateAnchorIndexByContext,
    findTopLevelMaxOverlapHit,
    isDraggingFromDock,
    resolveTopLevelOverlapPreviewIndex,
    scheduleFolderAutoOpen,
    triggerTopLevelDwellEvasion,
    findHitByContext,
    publishMoveDragState,
  })

  const scheduleDragMove = (pointerId: number, x: number, y: number) => {
    syncRawDragPointer(pointerId, x, y)
    queuedDragMoveRef.current = { pointerId, x, y }
    if (dragMoveRafRef.current !== null) return
    dragMoveRafRef.current = window.requestAnimationFrame(() => {
      dragMoveRafRef.current = null
      const queued = queuedDragMoveRef.current
      queuedDragMoveRef.current = null
      if (!queued) return
      const activeDrag = dragRef.current
      measureDragFrame('paged', () => processDragMove(queued.pointerId, queued.x, queued.y), {
        draggingItemCount: activeDrag?.draggingIds.length ?? 0,
        draggingContext: activeDrag?.context ?? null,
        draggingItemKind: activeDrag?.draggingItem.kind ?? null,
      })
    })
  }

  const flushDragMove = (pointerId: number, x: number, y: number) => {
    syncRawDragPointer(pointerId, x, y)
    queuedDragMoveRef.current = { pointerId, x, y }
    if (dragMoveRafRef.current !== null) {
      cancelAnimationFrame(dragMoveRafRef.current)
      dragMoveRafRef.current = null
    }
    const queued = queuedDragMoveRef.current
    queuedDragMoveRef.current = null
    if (!queued) return
    processDragMove(queued.pointerId, queued.x, queued.y)
  }

  const finishActiveDrag = (pointerId: number) => {
    let completedDrag = dragRef.current
    if (completedDrag?.context === 'folder') {
      const pointer = dragPointerRef.current
      const panel = folderPanelRef.current
      if (pointer && panel) {
        const panelRect = panel.getBoundingClientRect()
        const releasedOnFolderMask = isPointOutsideFolderContent(
          { x: pointer.pointerX, y: pointer.pointerY },
          panelRect
        )
        const canExitThroughMask = canExitFolderThroughMask({
          dragStartedInFolder: dragStartedInFolderRef.current,
          enteredFolderContent: enteredFolderContentRef.current,
        })
        if (releasedOnFolderMask && canExitThroughMask) {
          clearFolderExitTimer()
          completedDrag = moveDragToTopLevelContext(
            {
              ...completedDrag,
              pointerX: pointer.pointerX,
              pointerY: pointer.pointerY,
            },
            resolveTopLevelContextAtPoint(pointer.pointerX, pointer.pointerY),
            pointer.pointerX,
            pointer.pointerY
          )
          commitDragState(completedDrag)
        }
      }
    }
    const impactTarget = completedDrag ? resolveOuterDropImpactTarget(completedDrag) : null
    if (!finishDrag(pointerId)) return
    restoreDragOriginFocus(dragOriginFocusRef)
    if (impactTarget) {
      dropImpactSequenceRef.current += 1
      setDropImpact({ ...impactTarget, sequence: dropImpactSequenceRef.current })
    }
    dragPointerCaptureTargetRef.current = releaseDragPointerCapture(
      dragPointerCaptureTargetRef.current,
      pointerId
    )
    if (completedDrag && completedDrag.draggingIds.length > 0) {
      unselectIcons(completedDrag.draggingIds)
    }
    clearOuterDwellTimer()
    clearFolderAutoOpenTimer()
    clearFolderExitTimer()
    suppressClickUntilRef.current = performance.now() + 300
  }

  const abortPendingDrag = (pointerId: number) => {
    if (pendingRef.current?.pointerId !== pointerId) return
    clearPending()
    restoreDragOriginFocus(dragOriginFocusRef)
    suppressClickUntilRef.current = performance.now() + 300
  }

  const cancelActiveDrag = (pointerId: number) => {
    if (dragRef.current?.pointerId !== pointerId) return
    clearOuterDwellTimer()
    clearFolderAutoOpenTimer()
    clearFolderExitTimer()
    clearEdgeSwitchTimer()
    cancelQueuedDragMove()
    dragPointerCaptureTargetRef.current = releaseDragPointerCapture(
      dragPointerCaptureTargetRef.current,
      pointerId
    )
    commitDragState(null)
    restoreDragOriginFocus(dragOriginFocusRef)
  }

  const keyboardWorkflow = usePagedKeyboardDragWorkflow({
    selectionMode,
    columns,
    rows,
    itemWidth,
    itemHeight,
    gridGap: config.gridGap,
    gridRef,
    tileRefs,
    currentPageRef,
    pageSizeRef,
    pageCount,
    setCurrentPage,
    dragRef,
    pendingRef,
    dragOriginFocusRef,
    pendingPointerCaptureTargetRef,
    beginDrag,
    scheduleDragMove,
    flushDragMove,
    finishActiveDrag,
    cancelActiveDrag,
    dragPointerRef,
  })

  const { armPointerControllerSession, prepareDragOut, hasPendingDragOut } = useGridDragLifecycle({
    pendingRef,
    dragRef,
    controllerRefs: {
      beginDrag: beginDragFnRef,
      onDragMove: onDragMoveFnRef,
      flushDragMove: flushDragMoveFnRef,
      finishDrag: finishDragFnRef,
      clearPending: clearPendingFnRef,
      abortPending: abortPendingFnRef,
      cancelDrag: cancelDragFnRef,
    },
    actions: {
      beginDrag,
      onDragMove: scheduleDragMove,
      flushDragMove,
      finishDrag: finishActiveDrag,
      clearPending,
      abortPending: abortPendingDrag,
      cancelDrag: cancelActiveDrag,
    },
    pendingMoveTolerance: config.dragPendingMoveTolerance,
    selectionMode,
    suppressClickUntilRef,
  })

  const armPendingPointerDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    pending: Pick<PendingDrag, 'context' | 'sourceFolderId' | 'itemId'>
  ) => {
    if (event.button !== 0) return
    armPointerControllerSession()
    dragOriginFocusRef.current = captureDragOriginFocus(event.currentTarget)
    const rect = event.currentTarget.getBoundingClientRect()
    const pointerId = event.pointerId
    const { dragOutOrigin, captureTarget } = prepareDragOut(
      pending.context,
      itemById.get(pending.itemId),
      event,
      rect
    )
    pendingPointerCaptureTargetRef.current = captureTarget
    pendingRef.current = {
      ...pending,
      activateOnMove: Boolean(dragOutOrigin),
      pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      dragOutOrigin,
    }
    clearTimer()
    timerRef.current = window.setTimeout(() => {
      const queued = pendingRef.current
      if (!queued || queued.pointerId !== pointerId) return
      beginDrag(queued, queued.startX, queued.startY)
    }, config.dragLongPressMs)
  }

  const handleTilePointerDown = (event: ReactPointerEvent<HTMLDivElement>, itemId: string) =>
    armPendingPointerDrag(event, { context: 'outer', sourceFolderId: null, itemId })
  const handleFolderTilePointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    folderId: string,
    itemId: string
  ) => armPendingPointerDrag(event, { context: 'folder', sourceFolderId: folderId, itemId })

  const handleDockItemPointerDown = (event: ReactPointerEvent<HTMLDivElement>, itemId: string) =>
    armPendingPointerDrag(event, { context: 'dock', sourceFolderId: null, itemId })

  const handleTileClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (performance.now() < suppressClickUntilRef.current) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  const clearOuterDragInteractionForPageSwitch = () => {
    const current = dragRef.current
    if (!current || current.context !== 'outer') return
    clearOuterDwellTimer()
    commitDragState({ ...clearOuterInteractionForPageSwitch(current), dockPreviewIndex: null })
  }

  const syncDockDragPreview = () => {
    const current = dragRef.current
    if (!current || current.context !== 'dock') return
    const pointer = dragPointerRef.current
    scheduleDragMove(
      current.pointerId,
      pointer?.pointerX ?? current.pointerX,
      pointer?.pointerY ?? current.pointerY
    )
  }

  useEffect(
    () => () => {
      const activePointerId = dragRef.current?.pointerId ?? pendingRef.current?.pointerId
      dragPointerCaptureTargetRef.current = releaseDragPointerCapture(
        dragPointerCaptureTargetRef.current,
        activePointerId
      )
      pendingPointerCaptureTargetRef.current = releaseDragPointerCapture(
        pendingPointerCaptureTargetRef.current,
        activePointerId
      )
      clearTimer()
      clearOuterDwellTimer()
      clearFolderAutoOpenTimer()
      clearFolderExitTimer()
      clearEdgeSwitchTimer()
      cancelQueuedDragMove()
    },
    [clearEdgeSwitchTimer]
  )

  return {
    dragState,
    dragRef,
    dragPointerRef,
    folderDropFlight,
    multiDropFlight,
    dropImpact,
    folderPreviewFreezeTargetId,
    folderCreateTransitionTargetId,
    hiddenOuterItemIds,
    frozenOuterOrder,
    keyboard: keyboardWorkflow,
    hasPendingDragOut,
    handleTilePointerDown,
    handleFolderTilePointerDown,
    handleDockItemPointerDown,
    handleTileClickCapture,
    clearEdgeSwitchTimer,
    clearOuterDragInteractionForPageSwitch,
    syncDockDragPreview,
    edgePaging,
  }
}
