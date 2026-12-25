import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import type { DesktopIcon, IconSize } from '../../../types'
import type { FolderLayoutProfileId, GridItem, HotseatEntry, PersistedLayout } from '../model'
import { getGridItemSpan, getId } from '../model'
import { compactEmptyPages, areSlotsEqual } from '../domain/slots'
import { clampNumber } from '../domain/geometry'
import {
  buildPersistedLayout,
  hydrateDockKeys,
  hydrateLayout,
  readLayoutStrict,
  serializeItems,
  writeLayout,
} from '../services/layoutStore'
import {
  buildPersistedItemCoordinates,
  canPlaceItemAtAnchorIndex,
  normalizeOuterSlots,
  resizeSlotPages,
} from '../domain/topLevelLayout'
import { resolveOuterItemIds } from '../domain/dock'
import {
  resolveLayoutHydrationSource,
  shouldResetPersistedLayoutCache,
} from '../domain/layoutHydrationPolicy'
import {
  fitGridItemCount,
  getPagedLayoutConfigurationKey,
  getLayoutNormalizationMetrics,
  isSamePagedLayoutConfiguration,
  isSuspiciousSingleCellPageGeometry,
} from '../domain/gridGeometry'
import { filterItemsByIds } from '../domain/gridItems'
import { measureLayoutPerformance } from '../domain/layoutPerformance'
import { createLayoutDimensionsTracker } from '../state/layoutDimensionsTracker'
import { IMPORT_HIGHLIGHT_MS } from '../constants'
import { getFolderLayoutProfile } from '../domain/folderLayout'
import { gridProbe, initialPage } from '../../ai/preview/measurement'
import { durableDock, forLayoutWrite } from '../domain/dockPersistence'
import { hydrateHotseatEntries } from '../domain/hotseatLayout'
import { useWidgetResizeHandler } from './useWidgetResizeHandler'
import { getPagedGridChrome, syncPagedGridInsets } from './pagedGridInsets'
import { prepareMeasuredPagedLayout } from '../domain/pagedLayoutHydration'

export interface PagedImportPlacementRequest {
  token: number
  iconKeys: string[]
  targetGroupId?: string
}

interface UsePagedIconGridLayoutParams {
  icons: DesktopIcon[]
  layoutResetToken: number
  previewLayout?: PersistedLayout
  onPreviewChange?: (layout: PersistedLayout) => void
  importPlacementRequest?: PagedImportPlacementRequest | null
  dockEnabled: boolean
  geometryKey: string
  columnWidth: number
  rowHeight: number
  iconSize?: IconSize
  windowGeometryPending?: boolean
  onBeforeLayoutChange?: () => void
}

interface LockedGeometry {
  key: string
  columns: number
  rows: number
}

export function usePagedIconGridLayout({
  icons,
  layoutResetToken,
  previewLayout,
  onPreviewChange,
  importPlacementRequest,
  dockEnabled,
  geometryKey: measuredGeometryKey,
  columnWidth,
  rowHeight,
  iconSize,
  windowGeometryPending = false,
  onBeforeLayoutChange,
}: UsePagedIconGridLayoutParams) {
  const geometryKey = getPagedLayoutConfigurationKey(measuredGeometryKey)
  const containerRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const importHighlightTimerRef = useRef<number | null>(null)
  const hydratedRef = useRef(false)
  const layoutBaselineRef = useRef(false)
  const persistedDimsRef = useRef<{ pageSize: number; columns: number } | null>(null)
  const persistedCoordinatesRef = useRef<PersistedLayout['coordinates']>(undefined)
  const lockedGeometryRef = useRef<LockedGeometry | null>(null)
  const persistedGeometryKeyRef = useRef<string | null>(null)
  const persistedLayoutRef = useRef<PersistedLayout | null>(null)
  const persistedScrollGroupsRef = useRef<PersistedLayout['scrollGroups']>(undefined)
  const persistedFolderProfileIdRef = useRef<FolderLayoutProfileId | undefined>(undefined)
  const persistedLayoutLoadedRef = useRef(false)
  const persistedLayoutLoadPromiseRef = useRef<Promise<PersistedLayout | null> | null>(null)
  const hydrationBlockedRef = useRef(false)
  const hydratedLayoutResetTokenRef = useRef(layoutResetToken)
  const persistedLayoutResetTokenRef = useRef<number | null>(null)
  const layoutWriteQueueRef = useRef<Promise<void>>(Promise.resolve())
  const appliedImportPlacementTokenRef = useRef<number | null>(null)
  const itemsRef = useRef<GridItem[]>([])
  const outerSlotsRef = useRef<Array<string | null>>([])
  const wasEnabled = useRef(dockEnabled)
  const storedDock = useRef(durableDock(null, []))
  const dockKeysRef = useRef<Array<string | null>>([])
  const hotseatEntriesRef = useRef<HotseatEntry[] | undefined>(undefined)
  const currentPageRef = useRef(0)
  const pageSizeRef = useRef(1)
  const layoutReadyRef = useRef(false)

  const [pageGeometry, setPageGeometry] = useState({
    columns: 1,
    rows: 1,
    hydrationTick: -1,
    key: '',
  })
  const { columns, rows } = pageGeometry
  const [normalizedGeometry, setNormalizedGeometry] = useState<typeof pageGeometry | null>(null)
  const [layoutHydrationTick, setLayoutHydrationTick] = useState(0)
  // 槽位、行列和本次恢复必须属于同一轮布局，才能对外显示页数。
  const layoutReady =
    !windowGeometryPending &&
    normalizedGeometry === pageGeometry &&
    pageGeometry.hydrationTick === layoutHydrationTick &&
    pageGeometry.key === geometryKey
  const [currentPage, setCurrentPage] = useState(0)
  const [itemWidth, setItemWidth] = useState(columnWidth)
  const [itemHeight, setItemHeight] = useState(rowHeight)
  const [items, setItems] = useState<GridItem[]>([])
  const [importHighlightIds, setImportHighlightIds] = useState<string[]>([])
  const [outerSlots, setOuterSlots] = useState<Array<string | null>>([])
  const [dockKeys, setDockKeys] = useState<Array<string | null>>([])
  const [hotseatEntries, setHotseatEntries] = useState<HotseatEntry[] | undefined>(undefined)
  const [hydrationError, setHydrationError] = useState<string | null>(null)
  const [folderLayoutProfileId, setFolderLayoutProfileId] =
    useState<FolderLayoutProfileId>('standard')
  const [layoutDimensionsTracker] = useState(() =>
    createLayoutDimensionsTracker({ pageSize: Math.max(1, columns * rows), columns })
  )
  const readLayoutHydrationEnvironment = useEffectEvent(() => ({
    dockEnabled,
    geometryKey,
    layoutReady,
    pageGeometry,
    onBeforeLayoutChange,
  }))

  const itemIds = useMemo(() => items.map(getId), [items])
  const itemLayoutSignature = useMemo(
    () =>
      items
        .map(item =>
          item.kind === 'folder'
            ? `${item.id}:${item.size}`
            : item.kind === 'widget'
              ? `${item.id}:${item.spanX}x${item.spanY}`
              : `${item.key}:${item.size ?? '1x1'}`
        )
        .join('|'),
    [items]
  )
  const activeDockKeys = useMemo(() => (dockEnabled ? dockKeys : []), [dockEnabled, dockKeys])
  const outerItemIds = useMemo(
    () => resolveOuterItemIds(itemIds, activeDockKeys),
    [activeDockKeys, itemIds]
  )
  const pageSize = Math.max(1, columns * rows)
  const handleResizeWidget = useWidgetResizeHandler({
    itemsRef,
    outerSlotsRef,
    dockKeysRef,
    pageSizeRef,
    columns,
    setItems,
    setOuterSlots,
  })

  const clearImportHighlightTimer = () => {
    if (importHighlightTimerRef.current === null) return
    window.clearTimeout(importHighlightTimerRef.current)
    importHighlightTimerRef.current = null
  }

  useEffect(() => {
    let cancelled = false

    const hydrate = async () => {
      if (!hydratedRef.current && icons.length === 0 && !previewLayout) return

      let persisted: PersistedLayout | null = null
      const hydrationSource = resolveLayoutHydrationSource({
        hydrated: hydratedRef.current,
        hydratedResetToken: hydratedLayoutResetTokenRef.current,
        currentResetToken: layoutResetToken,
      })

      if (previewLayout) {
        persisted = previewLayout
      } else if (hydrationSource === 'memory') {
        const layoutDimensions = layoutDimensionsTracker.read()
        persisted = {
          items: serializeItems(itemsRef.current),
          slots: outerSlotsRef.current,
          dockKeys: dockKeysRef.current,
          pageSize: layoutDimensions.pageSize,
          columns: layoutDimensions.columns,
          coordinates: buildPersistedItemCoordinates(
            outerSlotsRef.current,
            itemsRef.current,
            layoutDimensions.pageSize,
            layoutDimensions.columns
          ),
          geometryKey: persistedGeometryKeyRef.current ?? undefined,
          folderProfileId: persistedFolderProfileIdRef.current,
          hotseatEntries: hotseatEntriesRef.current,
        }
      } else {
        if (
          shouldResetPersistedLayoutCache({
            cachedResetToken: persistedLayoutResetTokenRef.current,
            currentResetToken: layoutResetToken,
          })
        ) {
          persistedLayoutRef.current = null
          persistedLayoutLoadedRef.current = false
          persistedLayoutLoadPromiseRef.current = null
          persistedLayoutResetTokenRef.current = layoutResetToken
        }
        if (!persistedLayoutLoadedRef.current) {
          persistedLayoutLoadPromiseRef.current ??= readLayoutStrict()
          try {
            const loaded = await persistedLayoutLoadPromiseRef.current
            if (cancelled) return
            persistedLayoutRef.current = loaded
            hydrationBlockedRef.current = false
            setHydrationError(null)
          } catch (error) {
            if (cancelled) return
            hydrationBlockedRef.current = true
            persistedLayoutRef.current = null
            setHydrationError(String(error))
            console.error('Failed to hydrate persisted launchpad layout:', error)
            if (hydratedRef.current) return
          }
          persistedLayoutLoadedRef.current = true
        }
        if (cancelled) return
        persisted = persistedLayoutRef.current
      }

      const hydrationEnvironment = readLayoutHydrationEnvironment()
      const hydratedLayout = measureLayoutPerformance(
        'hydrate',
        () => hydrateLayout(icons, persisted),
        { scope: 'paged', itemCount: icons.length }
      )
      const nextItems = hydratedLayout.items
      const persistedForItems = hydratedLayout.layout
      const nextItemIds = nextItems.map(getId)
      if (hydrationSource !== 'memory' || previewLayout)
        storedDock.current = durableDock(
          persistedForItems,
          hydrateDockKeys(nextItemIds, persistedForItems?.dockKeys)
        )
      const nextDockKeys = hydrationEnvironment.dockEnabled
        ? hydrateDockKeys(nextItemIds, persistedForItems?.dockKeys)
        : []
      const nextHotseatEntries = hydrateHotseatEntries(
        persistedForItems?.hotseatEntries,
        nextDockKeys,
        nextItemIds
      )
      const rawSlots = (persistedForItems?.slots ?? []).map(key =>
        key ? key.replace(/^(desktop|customapp):/, '') : null
      )
      const prepared = hydrationEnvironment.layoutReady
        ? prepareMeasuredPagedLayout({
            layout: persistedForItems,
            items: nextItems,
            dockKeys: nextDockKeys,
            slots: rawSlots,
            geometry: hydrationEnvironment.pageGeometry,
          })
        : null
      const nextSlots = prepared?.slots ?? rawSlots
      const hasDims = Boolean(
        persisted?.pageSize && persisted?.columns && persisted.pageSize > 1 && persisted.columns > 1
      )

      persistedDimsRef.current = hasDims
        ? { pageSize: persisted!.pageSize!, columns: persisted!.columns! }
        : null
      persistedCoordinatesRef.current = persistedForItems?.coordinates
      persistedGeometryKeyRef.current = persisted?.geometryKey ?? null
      persistedScrollGroupsRef.current = persistedForItems?.scrollGroups
      persistedFolderProfileIdRef.current = persistedForItems?.folderProfileId
      setFolderLayoutProfileId(persistedForItems?.folderProfileId ?? 'standard')

      if (prepared) {
        // Capture the displayed pose immediately before publishing the complete replacement.
        if (hydrationSource === 'persisted') hydrationEnvironment.onBeforeLayoutChange?.()
        const previous = hydrationEnvironment.pageGeometry
        const nextGeometry =
          previous.columns === prepared.columns && previous.rows === prepared.rows
            ? previous
            : { ...previous, columns: prepared.columns, rows: prepared.rows }
        lockedGeometryRef.current = nextGeometry
        persistedGeometryKeyRef.current = nextGeometry.key
        layoutDimensionsTracker.update({
          columns: prepared.columns,
          pageSize: prepared.columns * prepared.rows,
        })
        const lastPage = Math.max(
          0,
          Math.ceil(prepared.slots.length / (prepared.columns * prepared.rows)) - 1
        )
        const nextPage = clampNumber(currentPageRef.current, 0, lastPage)
        currentPageRef.current = nextPage
        setCurrentPage(nextPage)
        setPageGeometry(nextGeometry)
        setNormalizedGeometry(nextGeometry)
      } else if (hydrationSource !== 'memory') {
        if (
          hasDims &&
          persisted?.geometryKey &&
          isSamePagedLayoutConfiguration(persisted.geometryKey, hydrationEnvironment.geometryKey)
        ) {
          const lockedColumns = persisted.columns!
          lockedGeometryRef.current = {
            key: persisted.geometryKey,
            columns: lockedColumns,
            rows: Math.max(1, Math.round(persisted.pageSize! / lockedColumns)),
          }
        } else {
          lockedGeometryRef.current = null
        }
      }
      if (!prepared) {
        layoutReadyRef.current = false
        layoutBaselineRef.current = false
        setLayoutHydrationTick(tick => tick + 1)
      }
      itemsRef.current = nextItems
      outerSlotsRef.current = nextSlots
      dockKeysRef.current = nextDockKeys
      hotseatEntriesRef.current = nextHotseatEntries
      setItems(nextItems)
      setOuterSlots(nextSlots)
      setDockKeys(nextDockKeys)
      setHotseatEntries(nextHotseatEntries)
      hydratedRef.current = true
      hydratedLayoutResetTokenRef.current = layoutResetToken
    }

    void hydrate()
    return () => {
      cancelled = true
    }
  }, [icons, layoutDimensionsTracker, layoutResetToken, previewLayout])

  useEffect(() => () => clearImportHighlightTimer(), [])
  useEffect(() => {
    if (!layoutReady || !previewLayout) return
    const page = initialPage(previewLayout)
    if (page <= 0) return
    const frame = requestAnimationFrame(() => setCurrentPage(page))
    return () => cancelAnimationFrame(frame)
  }, [layoutReady, previewLayout])

  useEffect(() => {
    itemsRef.current = items
    outerSlotsRef.current = outerSlots
    dockKeysRef.current = dockKeys
    hotseatEntriesRef.current = hotseatEntries
    if (!hydratedRef.current || !layoutBaselineRef.current || hydrationBlockedRef.current) return
    if (!layoutReady) return

    const layoutDimensions = layoutDimensionsTracker.read()
    if (layoutDimensions.pageSize === 1 && layoutDimensions.columns === 1) return

    const nextGeometryKey = lockedGeometryRef.current?.key ?? geometryKey
    if (previewLayout) {
      onPreviewChange?.(
        buildPersistedLayout(
          items,
          outerSlots,
          dockKeys,
          layoutDimensions.pageSize,
          layoutDimensions.columns,
          nextGeometryKey,
          persistedScrollGroupsRef.current,
          persistedFolderProfileIdRef.current,
          hotseatEntries
        )
      )
      return
    }
    if (dockEnabled !== wasEnabled.current) return
    const output = forLayoutWrite(
      storedDock.current,
      dockEnabled,
      items,
      outerSlots,
      dockKeys,
      hotseatEntries,
      persistedScrollGroupsRef.current,
      layoutDimensions.pageSize
    )
    storedDock.current = { keys: output.keys, entries: output.entries }
    layoutWriteQueueRef.current = layoutWriteQueueRef.current
      .then(() =>
        writeLayout(
          items,
          output.slots,
          output.keys,
          layoutDimensions.pageSize,
          layoutDimensions.columns,
          nextGeometryKey,
          output.groups,
          'paged',
          persistedFolderProfileIdRef.current,
          output.entries
        )
      )
      .catch(error => {
        console.error('Failed to persist launchpad layout:', error)
      })
  }, [
    dockEnabled,
    dockKeys,
    geometryKey,
    hotseatEntries,
    items,
    layoutDimensionsTracker,
    layoutReady,
    outerSlots,
    onPreviewChange,
    previewLayout,
  ])

  useEffect(() => {
    currentPageRef.current = currentPage
    if (containerRef.current?.dataset) containerRef.current.dataset.aiPage = `page-${currentPage}`
  }, [currentPage])

  useEffect(() => {
    const element = containerRef.current
    if (!element) return

    let animationFrame = 0
    const recalculate = () => {
      // 先恢复持久化行列，再测量；不能用启动/切屏过程中的尺寸归一化旧槽位。
      if (windowGeometryPending) return
      if (iconSize) syncPagedGridInsets(element, iconSize, dockEnabled)
      if (!hydratedRef.current || element.clientWidth <= 0 || element.clientHeight <= 0) return
      const tileWidth = columnWidth
      const tileHeight = rowHeight
      const hasWideItems = itemsRef.current.some(item => getGridItemSpan(item).cols > 1)
      const hasTallItems = itemsRef.current.some(item => getGridItemSpan(item).rows > 1)
      const minimumRows = hasTallItems ? 2 : 1
      const measuredRows = Math.max(minimumRows, fitGridItemCount(element.clientHeight, tileHeight))
      const measuredColumns = Math.max(
        hasWideItems ? 2 : 1,
        fitGridItemCount(element.clientWidth, tileWidth)
      )
      const measuredPageSize = Math.max(1, measuredColumns * measuredRows)
      const locked = lockedGeometryRef.current
      const report = gridProbe(previewLayout)
      const isLocked =
        !report && locked !== null && isSamePagedLayoutConfiguration(locked.key, geometryKey)

      if (
        !isLocked &&
        isSuspiciousSingleCellPageGeometry({
          columns: measuredColumns,
          rows: measuredRows,
          pageSize: measuredPageSize,
        })
      ) {
        return
      }

      const finalColumns = isLocked ? locked.columns : measuredColumns
      const finalRows = isLocked ? locked.rows : measuredRows
      report?.({
        geometryKey,
        width: element.clientWidth,
        height: element.clientHeight,
        columns: finalColumns,
        rows: finalRows,
      })
      if (!isLocked) {
        lockedGeometryRef.current = { key: geometryKey, columns: finalColumns, rows: finalRows }
      }
      setItemWidth(tileWidth)
      setItemHeight(tileHeight)
      setPageGeometry(previous =>
        previous.columns === finalColumns &&
        previous.rows === finalRows &&
        previous.hydrationTick === layoutHydrationTick &&
        previous.key === geometryKey
          ? previous
          : {
              columns: finalColumns,
              rows: finalRows,
              hydrationTick: layoutHydrationTick,
              key: geometryKey,
            }
      )
      layoutReadyRef.current = true
    }
    const schedule = () => {
      cancelAnimationFrame(animationFrame)
      animationFrame = requestAnimationFrame(() =>
        measureLayoutPerformance('measure', recalculate, {
          scope: 'paged',
          itemCount: itemsRef.current.length,
        })
      )
    }

    // Hidden WebViews can suspend animation frames. Measure the initial layout at commit.
    recalculate()
    const observer = new ResizeObserver(schedule)
    observer.observe(element)
    if (gridRef.current) observer.observe(gridRef.current)
    const { search, panel: dock } = getPagedGridChrome(element)
    if (search) observer.observe(search)
    if (dock) observer.observe(dock)
    window.addEventListener('resize', schedule)
    return () => {
      cancelAnimationFrame(animationFrame)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [
    columnWidth,
    dockEnabled,
    geometryKey,
    itemLayoutSignature,
    previewLayout,
    layoutHydrationTick,
    iconSize,
    rowHeight,
    windowGeometryPending,
  ])

  useEffect(() => {
    pageSizeRef.current = pageSize
  }, [pageSize])

  useEffect(() => {
    if (!hydratedRef.current || !layoutReadyRef.current) return
    if (windowGeometryPending) return
    if (pageGeometry.hydrationTick !== layoutHydrationTick || pageGeometry.key !== geometryKey) {
      return
    }
    const outerItems = filterItemsByIds(itemsRef.current, outerItemIds)
    const layoutMetrics = getLayoutNormalizationMetrics(outerItems, Math.max(1, columns), pageSize)
    const previousDimensions = layoutDimensionsTracker.read()
    layoutDimensionsTracker.update({
      pageSize: layoutMetrics.pageSize,
      columns: layoutMetrics.columns,
    })
    const currentCoordinates = buildPersistedItemCoordinates(
      outerSlotsRef.current,
      outerItems,
      previousDimensions.pageSize,
      previousDimensions.columns
    )

    const normalized = measureLayoutPerformance(
      'normalize',
      () =>
        !layoutBaselineRef.current
          ? persistedDimsRef.current
            ? resizeSlotPages(
                outerSlotsRef.current,
                outerItems,
                persistedDimsRef.current.pageSize,
                layoutMetrics.pageSize,
                persistedDimsRef.current.columns,
                layoutMetrics.columns,
                persistedCoordinatesRef.current ?? null
              )
            : normalizeOuterSlots(
                outerSlotsRef.current,
                outerItems,
                layoutMetrics.pageSize,
                layoutMetrics.columns
              )
          : resizeSlotPages(
              outerSlotsRef.current,
              outerItems,
              previousDimensions.pageSize,
              layoutMetrics.pageSize,
              previousDimensions.columns,
              layoutMetrics.columns,
              currentCoordinates
            ),
      {
        scope: 'paged',
        itemCount: outerItems.length,
        columns: layoutMetrics.columns,
        pageSize: layoutMetrics.pageSize,
      }
    )
    layoutBaselineRef.current = true

    // 不做稀疏页"修复"：用户把图标分摊到多页是合法布局，页数多不等于数据损坏。
    // 此处只做空页压缩；若未来出现真正的数据损坏场景，应从源头修复而非压扁用户布局。
    const compacted = compactEmptyPages(normalized, layoutMetrics.pageSize)
    if (
      normalizedGeometry === pageGeometry &&
      areSlotsEqual(compacted, outerSlotsRef.current) &&
      previousDimensions.columns === layoutMetrics.columns &&
      previousDimensions.pageSize === layoutMetrics.pageSize
    ) {
      return
    }
    setNormalizedGeometry(pageGeometry)
    outerSlotsRef.current = compacted
    setOuterSlots(compacted)
  }, [
    columns,
    dockEnabled,
    geometryKey,
    layoutDimensionsTracker,
    layoutHydrationTick,
    normalizedGeometry,
    outerItemIds,
    pageGeometry,
    pageSize,
    windowGeometryPending,
  ])

  useEffect(() => {
    wasEnabled.current = dockEnabled
    if (!hydratedRef.current || previewLayout) return
    const keys = hydrateDockKeys(itemsRef.current.map(getId), storedDock.current.keys)
    setDockKeys(dockEnabled ? keys : [])
    setHotseatEntries(
      dockEnabled
        ? hydrateHotseatEntries(storedDock.current.entries, keys, itemsRef.current.map(getId))
        : undefined
    )
  }, [dockEnabled, previewLayout])

  useEffect(() => {
    const request = importPlacementRequest
    if (!request || request.iconKeys.length === 0) return
    if (appliedImportPlacementTokenRef.current === request.token) return
    if (!hydratedRef.current || !layoutReadyRef.current || !layoutBaselineRef.current) return

    const outerItems = filterItemsByIds(itemsRef.current, outerItemIds)
    if (outerItems.length === 0) {
      appliedImportPlacementTokenRef.current = request.token
      return
    }
    const outerItemIdSet = new Set(outerItemIds)
    const importedIds = request.iconKeys.filter(id => outerItemIdSet.has(id))
    if (importedIds.length === 0) {
      appliedImportPlacementTokenRef.current = request.token
      return
    }

    const importedIdSet = new Set(importedIds)
    const outerItemById = new Map(outerItems.map(item => [getId(item), item]))
    const layoutDimensions = layoutDimensionsTracker.read()
    const safeColumns = Math.max(1, layoutDimensions.columns || columns)
    const safePageSize = Math.max(1, layoutDimensions.pageSize || pageSize)
    const activePage = clampNumber(currentPageRef.current, 0, Number.MAX_SAFE_INTEGER)
    const currentPageStart = activePage * safePageSize
    const currentPageEnd = currentPageStart + safePageSize
    let workingSlots = outerSlotsRef.current.map(slot =>
      typeof slot === 'string' && importedIdSet.has(slot) ? null : slot
    )
    const preferredAnchorById = new Map<string, number>()
    const displacedIdSet = new Set<string>()
    let tailFillIndex = currentPageEnd - 1

    for (const id of importedIds) {
      const item = outerItemById.get(id)
      if (!item) continue
      const span = getGridItemSpan(item)
      let placed = false
      for (let anchorIndex = currentPageStart; anchorIndex < currentPageEnd; anchorIndex += 1) {
        if (
          !canPlaceItemAtAnchorIndex(
            workingSlots,
            outerItems,
            anchorIndex,
            span,
            safeColumns,
            safePageSize
          )
        ) {
          continue
        }
        preferredAnchorById.set(id, anchorIndex)
        workingSlots[anchorIndex] = id
        placed = true
        break
      }
      if (placed || span.cols > 1 || span.rows > 1) continue

      while (tailFillIndex >= currentPageStart) {
        const occupant = workingSlots[tailFillIndex]
        if (typeof occupant === 'string' && importedIdSet.has(occupant)) {
          tailFillIndex -= 1
          continue
        }
        if (typeof occupant === 'string') displacedIdSet.add(occupant)
        preferredAnchorById.set(id, tailFillIndex)
        workingSlots[tailFillIndex] = id
        tailFillIndex -= 1
        break
      }
    }

    const fallbackOriginAnchorById = new Map<string, number>()
    displacedIdSet.forEach(id => fallbackOriginAnchorById.set(id, currentPageEnd))
    if (displacedIdSet.size > 0) {
      let nextPageVacant = 0
      for (let index = currentPageEnd; index < currentPageEnd + safePageSize; index += 1) {
        if (workingSlots[index] === undefined || workingSlots[index] === null) nextPageVacant += 1
      }
      if (displacedIdSet.size > nextPageVacant) {
        workingSlots = [
          ...workingSlots.slice(0, currentPageEnd),
          ...Array.from({ length: safePageSize }, () => null as string | null),
          ...workingSlots.slice(currentPageEnd),
        ]
      }
    }

    const nextSlots = compactEmptyPages(
      normalizeOuterSlots(workingSlots, outerItems, safePageSize, safeColumns, {
        preferredAnchorById,
        fallbackOriginAnchorById:
          fallbackOriginAnchorById.size > 0 ? fallbackOriginAnchorById : undefined,
        spillStrategy: 'row-major-forward',
      }),
      safePageSize
    )
    const currentPageHasImported = nextSlots
      .slice(currentPageStart, currentPageEnd)
      .some(slot => typeof slot === 'string' && importedIdSet.has(slot))
    const firstImportedAnchorIndex = nextSlots.findIndex(
      slot => typeof slot === 'string' && importedIdSet.has(slot)
    )
    const targetPage =
      firstImportedAnchorIndex >= 0
        ? Math.floor(firstImportedAnchorIndex / safePageSize)
        : activePage

    appliedImportPlacementTokenRef.current = request.token
    outerSlotsRef.current = nextSlots
    setOuterSlots(nextSlots)
    setImportHighlightIds(importedIds)
    clearImportHighlightTimer()
    importHighlightTimerRef.current = window.setTimeout(() => {
      setImportHighlightIds(current => {
        const next = current.filter(id => !importedIdSet.has(id))
        return next.length === current.length ? current : next
      })
      importHighlightTimerRef.current = null
    }, IMPORT_HIGHLIGHT_MS)

    if (!currentPageHasImported && targetPage !== currentPageRef.current) {
      currentPageRef.current = targetPage
      setCurrentPage(targetPage)
    }
  }, [columns, importPlacementRequest, layoutDimensionsTracker, outerItemIds, pageSize])

  return {
    containerRef,
    gridRef,
    itemsRef,
    outerSlotsRef,
    dockKeysRef,
    hotseatEntriesRef,
    currentPageRef,
    pageSizeRef,
    columns,
    rows,
    currentPage,
    setCurrentPage,
    itemWidth,
    itemHeight,
    items,
    setItems,
    handleResizeWidget,
    importHighlightIds,
    outerSlots,
    setOuterSlots,
    dockKeys,
    setDockKeys,
    hotseatEntries,
    setHotseatEntries,
    layoutDimensionsTracker,
    activeDockKeys,
    outerItemIds,
    pageSize,
    layoutReady,
    folderLayoutProfile: getFolderLayoutProfile(folderLayoutProfileId),
    hydrationError,
  }
}
