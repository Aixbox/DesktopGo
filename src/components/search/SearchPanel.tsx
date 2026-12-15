import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import type { SearchHistoryEntry } from '@/lib/search/history'
import type { SearchSource } from '@/lib/search/scope'
import type { SearchHit, SearchPreview, SearchRuntimeState, SearchSort } from '@/lib/search/types'
import type { BestMatchItem } from '@/lib/search/bestMatch'
import { MousePointerClick, RefreshCw } from 'lucide-react'
import { translate, useI18n } from '@/lib/i18n'
import { SearchHistoryPanel } from './SearchHistoryPanel'
import { SearchPreviewPane } from './SearchPreviewPane'
import { SearchSourceTabs } from './SearchSourceTabs'
import { SearchToolbar } from './SearchToolbar'
import { ShortcutSearchResults } from './ShortcutSearchResults'
import { SearchResultSectionHeader } from './SearchResultSectionHeader'
import { SearchResultsList } from './SearchResultsList'
import { Button } from '@/components/ui/button'

/*
 * 统一搜索时「最佳匹配」与「文件与文件夹」上下堆叠在同一结果区内：最佳匹配
 * 内部滚动、最多占 32vh，其余高度全部让给文件列表（flex-1），整块结果区的
 * 总高由 .search-results-body-height 控制，面板最低只到窗口底部上方一个输入框处。
 */
const UNIFIED_ICON_RESULTS_MAX_HEIGHT = '32vh'
const EVERYTHING_LIST_PANE_MIN_WIDTH = 220
const EVERYTHING_PREVIEW_MIN_WIDTH = 0
const SPLIT_DIVIDER_WIDTH = 16
const DEFAULT_LIST_PANE_RATIO = 0.58
const PANEL_TRANSITION = {
  duration: 0.18,
  ease: [0.22, 1, 0.36, 1] as const,
}

interface SearchPanelProps {
  session: number
  source: SearchSource
  keyword: string
  onSourceChange: (source: SearchSource) => void
  visible: boolean
  loading: boolean
  searchPending: boolean
  loadingMore: boolean
  error: string | null
  onRetry: () => void
  runtimeState: SearchRuntimeState
  totalResults: number
  loadedCount: number
  pageSize: number
  hasCommittedQuery: boolean
  getItemAt: (index: number) => SearchHit | null
  selectedItem: SearchHit | null
  selectedIndex: number
  iconResults: BestMatchItem[]
  selectedIconIndex: number
  onSelectIcon: (index: number) => void
  onActivateIcon: (item: BestMatchItem) => void
  onShortcutColumnCountChange: (columnCount: number) => void
  matchPath: boolean
  onMatchPathChange: (value: boolean) => void
  matchCase: boolean
  onMatchCaseChange: (value: boolean) => void
  regex: boolean
  onRegexChange: (value: boolean) => void
  wholeWord: boolean
  onWholeWordChange: (value: boolean) => void
  sort: SearchSort
  onSortChange: (sort: SearchSort) => void
  history: SearchHistoryEntry[]
  onHistorySelect: (entry: SearchHistoryEntry) => void
  onHistoryRemove: (id: string) => void
  onHistoryClear: () => void
  preview: SearchPreview | null
  previewLoading: boolean
  previewError: string | null
  previewVisible: boolean
  onPreviewToggle: () => void
  onVisibleRangeChange: (startIndex: number, endIndex: number) => void
  onSelect: (index: number) => void
  openOnDoubleClick: boolean
  onActivate: (item: SearchHit) => void
}

export function SearchPanel({
  session,
  source,
  keyword,
  onSourceChange,
  visible,
  loading,
  searchPending,
  loadingMore,
  error,
  onRetry,
  runtimeState,
  totalResults,
  loadedCount,
  pageSize,
  hasCommittedQuery,
  getItemAt,
  selectedItem,
  selectedIndex,
  iconResults,
  selectedIconIndex,
  onSelectIcon,
  onActivateIcon,
  onShortcutColumnCountChange,
  matchPath,
  onMatchPathChange,
  matchCase,
  onMatchCaseChange,
  regex,
  onRegexChange,
  wholeWord,
  onWholeWordChange,
  sort,
  onSortChange,
  history,
  onHistorySelect,
  onHistoryRemove,
  onHistoryClear,
  preview,
  previewLoading,
  previewError,
  previewVisible,
  onPreviewToggle,
  onVisibleRangeChange,
  onSelect,
  openOnDoubleClick,
  onActivate,
}: SearchPanelProps) {
  useI18n()

  const bodyViewportRef = useRef<HTMLDivElement | null>(null)
  const bodyContentRef = useRef<HTMLDivElement | null>(null)
  const splitContainerRef = useRef<HTMLDivElement | null>(null)
  const [listPaneWidth, setListPaneWidth] = useState<number | null>(null)
  const [splitContainerWidth, setSplitContainerWidth] = useState(
    EVERYTHING_LIST_PANE_MIN_WIDTH + SPLIT_DIVIDER_WIDTH
  )
  const [isResizingSplit, setIsResizingSplit] = useState(false)
  const prefersReducedMotion = useReducedMotion()
  const isEverything = source !== 'icons'
  const includesEverything = isEverything
  const isFileOnly = source === 'everything'
  const isUnified = source === 'all'
  const trimmedKeyword = keyword.trim()

  const clampListPaneWidth = useCallback((nextWidth: number, containerWidth: number) => {
    const availableWidth = Math.max(containerWidth - SPLIT_DIVIDER_WIDTH, 0)
    const maxListWidth = Math.max(
      EVERYTHING_LIST_PANE_MIN_WIDTH,
      availableWidth - EVERYTHING_PREVIEW_MIN_WIDTH
    )
    const minListWidth = Math.min(EVERYTHING_LIST_PANE_MIN_WIDTH, maxListWidth)

    return Math.min(Math.max(nextWidth, minListWidth), maxListWidth)
  }, [])

  const virtualCount = totalResults > 0 ? totalResults : loadedCount

  useEffect(() => {
    if (!visible || !isEverything || !previewVisible) return

    const container = splitContainerRef.current
    if (!container) return

    const syncWidth = () => {
      const containerWidth = container.clientWidth
      if (containerWidth <= 0) return

      setSplitContainerWidth(containerWidth)
      setListPaneWidth(current => {
        if (current === null) {
          return clampListPaneWidth(containerWidth * DEFAULT_LIST_PANE_RATIO, containerWidth)
        }
        return clampListPaneWidth(current, containerWidth)
      })
    }

    syncWidth()

    const resizeObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            syncWidth()
          })

    resizeObserver?.observe(container)

    return () => {
      resizeObserver?.disconnect()
    }
  }, [clampListPaneWidth, isEverything, previewVisible, visible])

  useEffect(() => {
    if (!isResizingSplit) return

    const handlePointerMove = (event: PointerEvent) => {
      const container = splitContainerRef.current
      if (!container) return

      const rect = container.getBoundingClientRect()
      const nextWidth = clampListPaneWidth(event.clientX - rect.left, rect.width)
      setListPaneWidth(nextWidth)
    }

    const stopResize = () => {
      setIsResizingSplit(false)
    }

    document.addEventListener('pointermove', handlePointerMove)
    document.addEventListener('pointerup', stopResize)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    return () => {
      document.removeEventListener('pointermove', handlePointerMove)
      document.removeEventListener('pointerup', stopResize)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [clampListPaneWidth, isResizingSplit])

  const handleSplitKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const container = splitContainerRef.current
    if (!container) return

    const containerWidth = container.clientWidth
    const currentWidth =
      listPaneWidth ?? clampListPaneWidth(containerWidth * DEFAULT_LIST_PANE_RATIO, containerWidth)
    const step = event.shiftKey ? 48 : 16
    let nextWidth: number | null = null

    switch (event.key) {
      case 'ArrowLeft':
        nextWidth = currentWidth - step
        break
      case 'ArrowRight':
        nextWidth = currentWidth + step
        break
      case 'Home':
        nextWidth = EVERYTHING_LIST_PANE_MIN_WIDTH
        break
      case 'End':
        nextWidth = containerWidth
        break
      default:
        return
    }

    event.preventDefault()
    setListPaneWidth(clampListPaneWidth(nextWidth, containerWidth))
  }

  const splitAriaMax = Math.max(
    EVERYTHING_LIST_PANE_MIN_WIDTH,
    splitContainerWidth - SPLIT_DIVIDER_WIDTH
  )
  const splitAriaNow = Math.round(
    listPaneWidth ??
      clampListPaneWidth(splitContainerWidth * DEFAULT_LIST_PANE_RATIO, splitContainerWidth)
  )

  const showHistoryState = includesEverything && !hasCommittedQuery && !error && virtualCount === 0
  // 文件结果展示态：此时结果区占据固定可用高度（.search-results-body-height），
  // 最佳匹配（若有）与文件列表在这块高度内分配。
  const showFileResults = includesEverything && !error && !showHistoryState && virtualCount > 0
  const showShortcutResults = !isFileOnly && Boolean(trimmedKeyword) && iconResults.length > 0
  const openHint =
    showShortcutResults || showFileResults ? (
      <p className="flex shrink-0 items-center gap-1.5 border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
        <MousePointerClick aria-hidden="true" className="size-3.5 shrink-0" />
        {openOnDoubleClick ? translate('单击选中，双击打开') : translate('单击打开')}
      </p>
    ) : null
  const panelTransition = prefersReducedMotion ? { duration: 0 } : PANEL_TRANSITION
  const isEverythingInitializing = isEverything && runtimeState === 'initializing'
  const everythingInitializingText = translate(
    'Everything 正在启动或建立索引，搜索结果可能暂不完整。'
  )
  const iconEmptyText = trimmedKeyword
    ? translate('没有匹配的快捷入口。')
    : translate('输入关键词以搜索快捷入口。')
  const everythingEmptyText =
    searchPending && virtualCount === 0
      ? translate('搜索中...')
      : isUnified
        ? translate('文件中没有匹配结果')
        : translate('没有结果')
  const effectiveEverythingEmptyText = isEverythingInitializing
    ? searchPending && virtualCount === 0
      ? translate('搜索中...')
      : everythingInitializingText
    : everythingEmptyText

  useLayoutEffect(() => {
    if (!visible || prefersReducedMotion || typeof ResizeObserver === 'undefined') return

    const viewport = bodyViewportRef.current
    const content = bodyContentRef.current
    if (!viewport || !content) return

    const resizeObserver = new ResizeObserver(([entry]) => {
      viewport.style.height = `${entry.contentRect.height}px`
    })
    resizeObserver.observe(content)

    return () => {
      resizeObserver.disconnect()
      viewport.style.removeProperty('height')
    }
  }, [visible, prefersReducedMotion, session])

  const everythingResultsContent = (
    <div
      ref={splitContainerRef}
      className={`relative min-h-0 flex-1 ${previewVisible ? 'flex' : 'block'}`}
    >
      <div
        className="relative h-full min-w-0"
        style={
          previewVisible && listPaneWidth !== null ? { width: listPaneWidth } : { width: '100%' }
        }
      >
        <SearchResultsList
          visible={visible && isEverything}
          loading={loading}
          loadingMore={loadingMore}
          totalResults={totalResults}
          loadedCount={loadedCount}
          pageSize={pageSize}
          getItemAt={getItemAt}
          selectedIndex={selectedIndex}
          onVisibleRangeChange={onVisibleRangeChange}
          onSelect={onSelect}
          openOnDoubleClick={openOnDoubleClick}
          onActivate={onActivate}
        />
      </div>

      {previewVisible ? (
        <>
          <button
            type="button"
            role="separator"
            aria-label={translate('调整预览宽度')}
            aria-orientation="vertical"
            aria-valuemin={EVERYTHING_LIST_PANE_MIN_WIDTH}
            aria-valuemax={splitAriaMax}
            aria-valuenow={splitAriaNow}
            aria-keyshortcuts="ArrowLeft ArrowRight Home End"
            data-resizing={isResizingSplit ? 'true' : undefined}
            className="search-split-divider relative z-10 flex shrink-0 items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/45"
            style={{ width: SPLIT_DIVIDER_WIDTH, cursor: 'col-resize' }}
            onPointerDown={event => {
              event.preventDefault()
              setIsResizingSplit(true)
            }}
            onKeyDown={handleSplitKeyDown}
          >
            <span aria-hidden="true" className="search-split-divider-grip pointer-events-none" />
          </button>

          <div
            className="min-w-0 flex-1 overflow-hidden"
            style={{ minWidth: EVERYTHING_PREVIEW_MIN_WIDTH }}
          >
            <SearchPreviewPane
              item={selectedItem}
              preview={preview}
              loading={previewLoading}
              error={previewError}
            />
          </div>
        </>
      ) : null}
    </div>
  )

  const bodyContent = (
    <div
      ref={bodyContentRef}
      className={source === 'icons' ? 'search-results-body-max-height flex flex-col' : undefined}
    >
      {isEverything && error ? (
        <div
          role="alert"
          className={`flex min-w-0 items-start justify-between gap-3 px-4 py-3 text-sm ${
            isEverythingInitializing
              ? 'text-amber-700 dark:text-amber-300'
              : 'text-red-700 dark:text-red-300'
          }`}
        >
          <span className="min-w-0 flex-1 break-words leading-5">{error}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetry}
            disabled={searchPending}
            className="shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {translate('重试')}
          </Button>
        </div>
      ) : null}

      {includesEverything && !error && showHistoryState ? (
        <SearchHistoryPanel
          entries={history}
          onSelect={onHistorySelect}
          onRemove={onHistoryRemove}
          onClear={onHistoryClear}
        />
      ) : null}

      {source === 'icons' ? (
        showShortcutResults ? (
          <ShortcutSearchResults
            items={iconResults}
            selectedIndex={selectedIconIndex}
            onSelect={onSelectIcon}
            onActivate={onActivateIcon}
            openOnDoubleClick={openOnDoubleClick}
            mode="grid"
            keyword={trimmedKeyword}
            onColumnCountChange={onShortcutColumnCountChange}
          />
        ) : (
          <div className="px-4 py-3 text-sm text-muted-foreground">{iconEmptyText}</div>
        )
      ) : null}

      {isUnified && showShortcutResults && !showFileResults ? (
        <ShortcutSearchResults
          items={iconResults}
          selectedIndex={selectedIconIndex}
          onSelect={onSelectIcon}
          onActivate={onActivateIcon}
          openOnDoubleClick={openOnDoubleClick}
          mode="compact"
          keyword={trimmedKeyword}
          heading="最佳匹配"
          maxBodyHeight={UNIFIED_ICON_RESULTS_MAX_HEIGHT}
        />
      ) : null}

      {includesEverything && !error && !showHistoryState && virtualCount === 0 ? (
        <div className="px-4 py-3 text-sm text-muted-foreground">
          {effectiveEverythingEmptyText}
        </div>
      ) : null}

      {showFileResults ? (
        <div className="search-results-body-height flex min-h-0 flex-col">
          {isUnified && showShortcutResults ? (
            <ShortcutSearchResults
              items={iconResults}
              selectedIndex={selectedIconIndex}
              onSelect={onSelectIcon}
              onActivate={onActivateIcon}
              openOnDoubleClick={openOnDoubleClick}
              mode="compact"
              keyword={trimmedKeyword}
              heading="最佳匹配"
              maxBodyHeight={UNIFIED_ICON_RESULTS_MAX_HEIGHT}
            />
          ) : null}
          {isUnified ? (
            <div className="shrink-0">
              <SearchResultSectionHeader
                title={translate('文件与文件夹')}
                count={totalResults > 0 ? totalResults : loadedCount}
              />
            </div>
          ) : null}
          {isEverythingInitializing ? (
            <div className="shrink-0 border-b border-amber-500/20 bg-amber-500/8 px-4 py-2 text-sm text-amber-700 dark:text-amber-300">
              {everythingInitializingText}
            </div>
          ) : null}
          {everythingResultsContent}
          {openHint}
        </div>
      ) : (
        openHint
      )}
    </div>
  )

  return (
    <div
      data-search-placeholder
      className="launchpad-search-shell absolute inset-x-0 top-[4.6rem] z-[35] mx-auto w-full max-w-2xl px-6"
    >
      <AnimatePresence key={session} initial={false}>
        {visible ? (
          <motion.div
            key="search-panel"
            initial={{ opacity: 1 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={panelTransition}
            className="launchpad-glass-panel-strong search-panel-surface pointer-events-auto relative overflow-hidden rounded-xl"
          >
            <div className="relative z-10">
              <div className="flex items-center justify-between gap-3 border-b border-border/70 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <SearchSourceTabs source={source} onChange={onSourceChange} />
                </div>

                {isFileOnly ? (
                  <div className="shrink-0">
                    <SearchToolbar
                      matchPath={matchPath}
                      onMatchPathChange={onMatchPathChange}
                      matchCase={matchCase}
                      onMatchCaseChange={onMatchCaseChange}
                      regex={regex}
                      onRegexChange={onRegexChange}
                      wholeWord={wholeWord}
                      onWholeWordChange={onWholeWordChange}
                      sort={sort}
                      onSortChange={onSortChange}
                      previewVisible={previewVisible}
                      onPreviewToggle={onPreviewToggle}
                    />
                  </div>
                ) : null}
              </div>

              <div
                ref={bodyViewportRef}
                className="overflow-hidden motion-safe:transition-[height] motion-safe:duration-180 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)]"
              >
                {bodyContent}
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
