import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react'
import { useReducedMotion } from 'framer-motion'
import type { GridItem, IconItem } from '../model'
import type { FolderLayoutProfile } from '../domain/folderLayout'
import { getId } from '../model'
import { compactEmptyPages, DRAG_HOLE_ID } from '../domain/slots'
import { moveDragHoleToIndex } from '../domain/evasionPolicy'
import {
  finalizeFolderExtractionInTopLevelLayout,
  findFolderIdContainingChild,
  getFolderChildSelectionsByIds,
  getFolderChildrenById,
  replaceFolderChildren,
} from '../domain/folderPolicy'
import {
  applyMultiOuterDropFromSession,
  applyAddToFolderFromSession,
  applyFolderCreateFromSession,
  applyOuterDropFromSession,
} from './scrollDropPolicy'
import { normalizeDockKeys, resolveOuterItemIds } from '../domain/dock'
import type { DragState, FolderDropFlight, GridDropLanding } from '../state/types'
import { OUTER_DRAG_RULES } from '../constants'
import { getGridDropLanding } from '../domain/dropLandingMotion'
import { normalizeOuterSlots } from '../domain/topLevelLayout'
import { resolveFolderCreateFlightTarget } from '../hooks/dropFlightGeometry'
import {
  compactOuterSlotsWithinPages,
  preserveCompactPreviewOrderForCommit,
} from './scrollTopLevelLayout'

interface IconConfigLike {
  imgSize: number
}

interface UseDragDropCommitParams {
  reorderAnimationMs: number
  iconConfig: IconConfigLike
  columns: number
  folderLayoutProfile?: FolderLayoutProfile
  outerDropMode?: 'paged' | 'compact-page'
  getOuterMinPageCount?: () => number
  pageSizeRef: MutableRefObject<number>
  tileRefs: MutableRefObject<Map<string, HTMLDivElement>>
  itemsRef: MutableRefObject<GridItem[]>
  outerSlotsRef: MutableRefObject<Array<string | null>>
  dockKeysRef: MutableRefObject<Array<string | null>>
  setItems: Dispatch<SetStateAction<GridItem[]>>
  setOuterSlots: Dispatch<SetStateAction<Array<string | null>>>
  setDockKeys: Dispatch<SetStateAction<Array<string | null>>>
  dragRef: MutableRefObject<DragState | null>
  setDragState: Dispatch<SetStateAction<DragState | null>>
  clearEdgeSwitchTimer: () => void
  resolveNearestDropOrderByContext: (state: DragState) => Array<string | null>
  resolveNearestSlotIndexByContext: (state: DragState) => number | null
  onFolderCreateCommitted?: (session: DragState, createdFolderId: string, targetId: string) => void
}

interface UseDragDropCommitResult {
  folderDropFlight: FolderDropFlight | null
  dropLanding: GridDropLanding | null
  folderPreviewFreezeTargetId: string | null
  folderCreateTransitionTargetId: string | null
  hiddenOuterItemIds: string[]
  frozenOuterOrder: Array<string | null> | null
  resetDropVisuals: () => void
  commitIntoExistingFolderForAutoOpen: (
    session: DragState,
    targetFolderId: string
  ) => IconItem[] | null
  finishDrag: (pointerId: number) => boolean
}

export function useScrollableDragDropCommit({
  reorderAnimationMs,
  iconConfig,
  columns,
  folderLayoutProfile,
  outerDropMode = 'paged',
  getOuterMinPageCount,
  pageSizeRef,
  tileRefs,
  itemsRef,
  outerSlotsRef,
  dockKeysRef,
  setItems,
  setOuterSlots,
  setDockKeys,
  dragRef,
  setDragState,
  clearEdgeSwitchTimer,
  resolveNearestDropOrderByContext,
  resolveNearestSlotIndexByContext,
  onFolderCreateCommitted,
}: UseDragDropCommitParams): UseDragDropCommitResult {
  const reducedMotion = useReducedMotion()
  const folderDropFlightTimerRef = useRef<number | null>(null)
  const folderCreateTransitionTimerRef = useRef<number | null>(null)
  const folderDropFlightIdRef = useRef(0)
  const [folderDropFlight, setFolderDropFlight] = useState<FolderDropFlight | null>(null)
  const [dropLanding, setDropLanding] = useState<GridDropLanding | null>(null)
  const [folderPreviewFreezeTargetId, setFolderPreviewFreezeTargetId] = useState<string | null>(
    null
  )
  const [folderCreateTransitionTargetId, setFolderCreateTransitionTargetId] = useState<
    string | null
  >(null)
  const [hiddenOuterItemIds, setHiddenOuterItemIds] = useState<string[]>([])
  const [frozenOuterOrder, setFrozenOuterOrder] = useState<Array<string | null> | null>(null)

  const getFolderMapById = (folderId: string | null, baseItems: GridItem[]) => {
    const map = new Map<string, IconItem>()
    if (!folderId) return map
    getFolderChildrenById(baseItems, folderId).forEach(child => {
      map.set(child.key, child)
    })
    return map
  }

  const hasIconRepresentation = (items: GridItem[], iconKey: string): boolean => {
    return items.some(
      item =>
        (item.kind === 'icon' && item.key === iconKey) ||
        (item.kind === 'folder' && item.children.some(child => child.key === iconKey))
    )
  }

  const resolveSourceTopLevelContext = (session: DragState): 'outer' | 'dock' | null => {
    if (findFolderIdContainingChild(itemsRef.current, session.draggingId)) return null
    return dockKeysRef.current.includes(session.draggingId) ? 'dock' : 'outer'
  }

  const filterItemsByIds = (items: GridItem[], ids: string[]) => {
    const idSet = new Set(ids)
    return items.filter(item => idSet.has(getId(item)))
  }

  const extractDraggedIconsFromSourceFolders = (
    base: GridItem[],
    session: DragState
  ): GridItem[] => {
    const draggedIds = session.draggingIds.length > 0 ? session.draggingIds : [session.draggingId]
    const selectedChildrenByFolderId = getFolderChildSelectionsByIds(base, draggedIds)
    if (selectedChildrenByFolderId.size === 0) return base

    let nextBase = base
    const extractedById = new Map<string, IconItem>()
    selectedChildrenByFolderId.forEach((children, folderId) => {
      children.forEach(child => {
        extractedById.set(child.key, child)
      })
      const draggedIdSet = new Set(children.map(child => child.key))
      const nextChildren = getFolderChildrenById(nextBase, folderId).filter(
        child => !draggedIdSet.has(child.key)
      )
      nextBase = replaceFolderChildren(nextBase, folderId, nextChildren, {
        collapseSingleChild: false,
      })
    })

    const existingIds = new Set(nextBase.map(getId))
    const extractedItems = Array.from(extractedById.values()).filter(
      child => !existingIds.has(child.key)
    )
    if (extractedItems.length === 0) {
      return nextBase
    }

    return [...nextBase, ...extractedItems]
  }

  const commitLayouts = (
    nextItems: GridItem[],
    nextOuterSlotsInput: Array<string | null>,
    nextDockKeysInput: Array<string | null>
  ) => {
    const nextItemIds = nextItems.map(getId)
    const normalizedDockKeys = normalizeDockKeys(nextDockKeysInput, nextItemIds)
    const nextOuterItemIds = resolveOuterItemIds(nextItemIds, normalizedDockKeys)
    const normalizedOuterSlots = normalizeOuterSlots(
      nextOuterSlotsInput,
      filterItemsByIds(nextItems, nextOuterItemIds),
      pageSizeRef.current,
      Math.max(1, columns)
    )
    const compactedOuterSlots =
      outerDropMode === 'compact-page'
        ? compactOuterSlotsWithinPages(
            normalizedOuterSlots,
            filterItemsByIds(nextItems, nextOuterItemIds),
            pageSizeRef.current,
            Math.max(1, columns),
            getOuterMinPageCount?.()
          )
        : compactEmptyPages(normalizedOuterSlots, pageSizeRef.current)
    itemsRef.current = nextItems
    outerSlotsRef.current = compactedOuterSlots
    dockKeysRef.current = normalizedDockKeys
    setItems(nextItems)
    setOuterSlots(compactedOuterSlots)
    setDockKeys(normalizedDockKeys)
  }

  const commitTopLevelSessionResult = (
    session: DragState,
    originalItems: GridItem[],
    originalOuterSlots: Array<string | null>,
    originalDockKeys: Array<string | null>,
    targetContext: 'outer' | 'dock',
    result: {
      items: GridItem[]
      slots: Array<string | null>
      folderDrop?: { accepted: boolean }
    }
  ) => {
    if (result.folderDrop && !result.folderDrop.accepted) {
      commitLayouts(originalItems, originalOuterSlots, originalDockKeys)
      return
    }
    if (
      session.sourceFolderId &&
      session.draggingItem.kind === 'icon' &&
      !hasIconRepresentation(result.items, session.draggingItem.key)
    ) {
      commitLayouts(originalItems, originalOuterSlots, originalDockKeys)
      return
    }

    const draggedDockIdSet = new Set(
      session.draggingIds.filter(id => originalDockKeys.includes(id))
    )
    const nextOuterSlots = targetContext === 'outer' ? result.slots : originalOuterSlots
    let nextDockKeys = targetContext === 'dock' ? [...result.slots] : [...originalDockKeys]
    if (targetContext !== 'dock' && draggedDockIdSet.size > 0) {
      nextDockKeys = nextDockKeys.map(key =>
        typeof key === 'string' && draggedDockIdSet.has(key) ? null : key
      )
    }

    const draggedFolderIds: string[] = Array.from(
      getFolderChildSelectionsByIds(
        originalItems,
        session.draggingIds.length > 0 ? session.draggingIds : [session.draggingId]
      ).keys()
    )
    let finalized = {
      items: result.items,
      outerSlots: nextOuterSlots,
      dockKeys: nextDockKeys,
    }
    draggedFolderIds.forEach(folderId => {
      finalized = finalizeFolderExtractionInTopLevelLayout(
        finalized.items,
        finalized.outerSlots,
        finalized.dockKeys,
        folderId
      )
    })
    commitLayouts(finalized.items, finalized.outerSlots, finalized.dockKeys)
  }

  const scheduleFolderCreateTransition = (folderId: string | null) => {
    if (folderCreateTransitionTimerRef.current !== null) {
      window.clearTimeout(folderCreateTransitionTimerRef.current)
      folderCreateTransitionTimerRef.current = null
    }
    setFolderCreateTransitionTargetId(folderId)
    if (!folderId) return
    folderCreateTransitionTimerRef.current = window.setTimeout(() => {
      setFolderCreateTransitionTargetId(prev => (prev === folderId ? null : prev))
      folderCreateTransitionTimerRef.current = null
    }, 34)
  }

  const resolveCreatedFolderId = (
    session: DragState,
    result: { items: GridItem[]; slots: Array<string | null> }
  ): string | null => {
    const targetId = session.folderPreviewTargetId
    if (!targetId) return null
    const targetSlotIndex = session.workingOrder.findIndex(slot => slot === targetId)
    if (targetSlotIndex < 0 || targetSlotIndex >= result.slots.length) return null
    const candidateId = result.slots[targetSlotIndex]
    if (!candidateId) return null
    const createdFolder = result.items.find(
      item => item.kind === 'folder' && getId(item) === candidateId
    )
    return createdFolder ? candidateId : null
  }

  const resetDropVisuals = () => {
    if (folderDropFlightTimerRef.current !== null) {
      window.clearTimeout(folderDropFlightTimerRef.current)
      folderDropFlightTimerRef.current = null
    }
    if (folderCreateTransitionTimerRef.current !== null) {
      window.clearTimeout(folderCreateTransitionTimerRef.current)
      folderCreateTransitionTimerRef.current = null
    }
    setFolderDropFlight(null)
    setDropLanding(null)
    setFolderPreviewFreezeTargetId(null)
    setFolderCreateTransitionTargetId(null)
    setHiddenOuterItemIds([])
    setFrozenOuterOrder(null)
  }

  const resolveCompactPreviewResult = (
    base: GridItem[],
    session: DragState
  ): { items: GridItem[]; slots: Array<string | null> } | null => {
    if (outerDropMode !== 'compact-page' || session.previewSlotIndex === null) return null
    const draggingIds = session.draggingIds.length > 0 ? session.draggingIds : [session.draggingId]
    if (!draggingIds.every(id => session.workingOrder.includes(id))) return null

    const previewSlots = preserveCompactPreviewOrderForCommit(session.workingOrder, base)
    if (!previewSlots) return null

    return {
      items: base,
      slots: previewSlots,
    }
  }

  const commitIntoExistingFolderForAutoOpen = (
    session: DragState,
    targetFolderId: string
  ): IconItem[] | null => {
    if (session.context === 'folder' || session.draggingItem.kind !== 'icon') return null

    const originalItems = itemsRef.current
    const targetFolder = originalItems.find(
      item => item.kind === 'folder' && getId(item) === targetFolderId
    )
    if (!targetFolder || targetFolder.kind !== 'folder') return null

    const originalOuterSlots = outerSlotsRef.current
    const originalDockKeys = dockKeysRef.current
    const baseForDrop = extractDraggedIconsFromSourceFolders(originalItems, session)
    const result = applyAddToFolderFromSession(
      baseForDrop,
      session,
      targetFolderId,
      folderLayoutProfile
    )
    const nextTargetFolder = result.items.find(
      item => item.kind === 'folder' && getId(item) === targetFolderId
    )
    if (
      !nextTargetFolder ||
      nextTargetFolder.kind !== 'folder' ||
      !nextTargetFolder.children.some(child => child.key === session.draggingId)
    ) {
      return null
    }

    resetDropVisuals()
    commitTopLevelSessionResult(
      session,
      originalItems,
      originalOuterSlots,
      originalDockKeys,
      session.context,
      result
    )
    return nextTargetFolder.children
  }

  const finishDrag = (pointerId: number): boolean => {
    const current = dragRef.current
    if (!current || current.pointerId !== pointerId) return false
    clearEdgeSwitchTimer()

    if (current.context === 'folder') {
      const folderMap = getFolderMapById(current.sourceFolderId, itemsRef.current)
      const target = current.hoverTargetId ? folderMap.get(current.hoverTargetId) : null
      const hasValidHoverTarget = Boolean(current.hoverTargetId && target)
      const dropOrder =
        hasValidHoverTarget && current.hoverTargetId
          ? current.hoverZone === 'center' &&
            current.draggingItem.kind === 'icon' &&
            target?.kind === 'icon'
            ? (() => {
                const targetIndex = current.workingOrder.indexOf(current.hoverTargetId)
                if (targetIndex < 0) return current.workingOrder
                return moveDragHoleToIndex(current.workingOrder, targetIndex)
              })()
            : current.workingOrder
          : resolveNearestDropOrderByContext(current)

      setItems(base => {
        if (!current.sourceFolderId || current.draggingItem.kind !== 'icon') return base
        const children = getFolderChildrenById(base, current.sourceFolderId)
        if (children.length === 0) return base
        const map = new Map<string, IconItem>()
        children.forEach(child => map.set(child.key, child))
        map.set(current.draggingId, current.draggingItem)
        const nextOrder = [...dropOrder]
        const holeIndex = nextOrder.indexOf(DRAG_HOLE_ID)
        if (holeIndex < 0) return base
        nextOrder[holeIndex] = current.draggingId
        const normalized = nextOrder.filter((id): id is string => id !== null)
        const nextChildren = normalized
          .map(id => map.get(id))
          .filter((item): item is IconItem => Boolean(item))
        if (nextChildren.length !== children.length) return base
        return replaceFolderChildren(base, current.sourceFolderId, nextChildren)
      })
    } else {
      const isMultiTopLevelDrag = current.draggingIds.length > 1
      const targetContext: 'outer' | 'dock' = current.context
      const topLevelMap = new Map<string, GridItem>()
      itemsRef.current.forEach(item => topLevelMap.set(getId(item), item))
      const source = current.draggingItem
      const sourceTopLevelContext = resolveSourceTopLevelContext(current)
      const switchingContainers =
        sourceTopLevelContext !== null && sourceTopLevelContext !== current.context
      const hasExplicitDropTarget =
        current.previewSlotIndex !== null ||
        current.folderPreviewTargetId !== null ||
        current.hoverTargetId !== null
      if ((current.sourceFolderId || switchingContainers) && !hasExplicitDropTarget) {
        resetDropVisuals()
        dragRef.current = null
        setDragState(null)
        return true
      }

      const addToFolderTargetId =
        current.folderPreviewTargetId ??
        (current.hoverTargetId &&
        current.hoverZone === 'center' &&
        current.hoverIou >= OUTER_DRAG_RULES.folderOverlapThreshold
          ? current.hoverTargetId
          : null)
      const existingFolderTarget = addToFolderTargetId ? topLevelMap.get(addToFolderTargetId) : null
      const canAddToExistingFolder =
        source.kind === 'icon' &&
        existingFolderTarget?.kind === 'folder' &&
        addToFolderTargetId !== null
      const folderTarget =
        current.folderPreviewTargetId !== null
          ? topLevelMap.get(current.folderPreviewTargetId)
          : null
      const canCreateFolder =
        current.folderPreviewTargetId !== null &&
        source.kind === 'icon' &&
        folderTarget?.kind === 'icon'
      const originalItems = itemsRef.current
      const originalOuterSlots = outerSlotsRef.current
      const originalDockKeys = dockKeysRef.current
      const baseForDrop = extractDraggedIconsFromSourceFolders(originalItems, current)
      const compactPreviewResult =
        targetContext === 'outer' ? resolveCompactPreviewResult(baseForDrop, current) : null

      if (canAddToExistingFolder) {
        setFolderPreviewFreezeTargetId(null)
        scheduleFolderCreateTransition(null)
        setHiddenOuterItemIds([])
        setFrozenOuterOrder(null)
        const result = applyAddToFolderFromSession(
          baseForDrop,
          current,
          addToFolderTargetId as string,
          folderLayoutProfile
        )
        commitTopLevelSessionResult(
          current,
          originalItems,
          originalOuterSlots,
          originalDockKeys,
          targetContext,
          result
        )
      } else if (isMultiTopLevelDrag) {
        setFolderPreviewFreezeTargetId(null)
        scheduleFolderCreateTransition(null)
        setFrozenOuterOrder(null)
        setHiddenOuterItemIds([])
        setDropLanding(getGridDropLanding(current, reducedMotion))
        const result =
          compactPreviewResult ??
          applyMultiOuterDropFromSession({
            base: baseForDrop,
            session: current,
            pageSize: pageSizeRef.current,
            columns,
            resolveNearestSlotIndexByContext,
            mode: targetContext === 'dock' ? 'linear' : outerDropMode,
            sourceSlots: targetContext === 'dock' ? originalDockKeys : originalOuterSlots,
            minPageCount: targetContext === 'outer' ? getOuterMinPageCount?.() : undefined,
          })
        commitTopLevelSessionResult(
          current,
          originalItems,
          originalOuterSlots,
          originalDockKeys,
          targetContext,
          result
        )
      } else if (canCreateFolder) {
        const targetId = current.folderPreviewTargetId as string
        const sourceItem = source.kind === 'icon' ? source : null
        const slotCenter =
          targetContext === 'outer' && sourceItem && !reducedMotion
            ? resolveFolderCreateFlightTarget(tileRefs.current.get(targetId), sourceItem.icon)
            : null
        if (targetContext === 'outer' && sourceItem && slotCenter) {
          if (folderDropFlightTimerRef.current !== null) {
            window.clearTimeout(folderDropFlightTimerRef.current)
            folderDropFlightTimerRef.current = null
          }

          const flightId = folderDropFlightIdRef.current + 1
          folderDropFlightIdRef.current = flightId
          setFolderPreviewFreezeTargetId(targetId)
          setHiddenOuterItemIds([current.draggingId])
          setFrozenOuterOrder(
            current.workingOrder.map(slot => (slot === DRAG_HOLE_ID ? null : slot))
          )
          setFolderDropFlight({
            id: flightId,
            icon: sourceItem.icon,
            startX: current.pointerX,
            startY: current.pointerY,
            startSize: iconConfig.imgSize,
            endX: slotCenter.x,
            endY: slotCenter.y,
            endSize: slotCenter.size,
          })

          folderDropFlightTimerRef.current = window.setTimeout(() => {
            const result = applyFolderCreateFromSession(baseForDrop, current)
            const createdFolderId = resolveCreatedFolderId(current, result)
            commitTopLevelSessionResult(
              current,
              originalItems,
              originalOuterSlots,
              originalDockKeys,
              targetContext,
              result
            )
            if (createdFolderId) {
              onFolderCreateCommitted?.(current, createdFolderId, targetId)
            }
            scheduleFolderCreateTransition(createdFolderId)
            setFolderDropFlight(prev => (prev && prev.id === flightId ? null : prev))
            setFolderPreviewFreezeTargetId(prev => (prev === targetId ? null : prev))
            setHiddenOuterItemIds(prev =>
              prev.length === 1 && prev.includes(current.draggingId) ? [] : prev
            )
            setFrozenOuterOrder(prev =>
              prev && prev.some(slot => slot === current.draggingId || slot === targetId)
                ? null
                : prev
            )
            folderDropFlightTimerRef.current = null
          }, reorderAnimationMs + 30)
        } else {
          setFolderPreviewFreezeTargetId(null)
          scheduleFolderCreateTransition(null)
          setHiddenOuterItemIds([])
          setFrozenOuterOrder(null)
          const result = applyFolderCreateFromSession(baseForDrop, current)
          const createdFolderId = resolveCreatedFolderId(current, result)
          commitTopLevelSessionResult(
            current,
            originalItems,
            originalOuterSlots,
            originalDockKeys,
            targetContext,
            result
          )
          if (createdFolderId) {
            onFolderCreateCommitted?.(current, createdFolderId, targetId)
          }
          scheduleFolderCreateTransition(createdFolderId)
        }
      } else {
        setFolderPreviewFreezeTargetId(null)
        scheduleFolderCreateTransition(null)
        setHiddenOuterItemIds([])
        setDropLanding(getGridDropLanding(current, reducedMotion))
        setFrozenOuterOrder(null)
        const result =
          compactPreviewResult ??
          applyOuterDropFromSession({
            base: baseForDrop,
            session: current,
            pageSize: pageSizeRef.current,
            columns,
            resolveNearestSlotIndexByContext,
            mode: targetContext === 'dock' ? 'linear' : outerDropMode,
            sourceSlots: targetContext === 'dock' ? originalDockKeys : originalOuterSlots,
            minPageCount: targetContext === 'outer' ? getOuterMinPageCount?.() : undefined,
          })
        commitTopLevelSessionResult(
          current,
          originalItems,
          originalOuterSlots,
          originalDockKeys,
          targetContext,
          result
        )
      }
    }

    dragRef.current = null
    setDragState(null)
    return true
  }

  useEffect(
    () => () => {
      if (folderDropFlightTimerRef.current !== null) {
        window.clearTimeout(folderDropFlightTimerRef.current)
        folderDropFlightTimerRef.current = null
      }
      if (folderCreateTransitionTimerRef.current !== null) {
        window.clearTimeout(folderCreateTransitionTimerRef.current)
        folderCreateTransitionTimerRef.current = null
      }
    },
    []
  )

  return {
    folderDropFlight,
    dropLanding,
    folderPreviewFreezeTargetId,
    folderCreateTransitionTargetId,
    hiddenOuterItemIds,
    frozenOuterOrder,
    resetDropVisuals,
    commitIntoExistingFolderForAutoOpen,
    finishDrag,
  }
}
