import { useEffect, useMemo, useRef, useState } from 'react'
import { AppWindow, Folder } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { IconContextMenu } from '@/components/icons/IconContextMenu'
import { NativeScrollArea } from '@/components/ui/native-scroll-area'
import { useIconStore } from '@/stores/iconStore'
import type { BestMatchItem } from '@/lib/search/bestMatch'
import { buildFuzzyHighlightSegments, buildLiteralHighlightSegments } from '@/lib/search/highlight'
import { ICON_SIZE_CONFIG } from '@/types'
import { FileResultContextMenu } from './FileResultContextMenu'
import { HighlightedText } from './HighlightedText'
import { SearchResultSectionHeader } from './SearchResultSectionHeader'
import { searchResultClickHandlers, type SearchResultMenu } from './searchResultClick'
import { SHORTCUT_GRID_COLUMN_GAP, resolveShortcutGridColumnCount } from './shortcutGridLayout'
import { useStableSearchEvent } from './useStableSearchEvent'
import { useVisibleSearchIcons } from './useVisibleSearchIcons'
import { SearchIcon } from './SearchIcon'

interface ShortcutSearchResultsProps {
  items: BestMatchItem[]
  selectedIndex: number
  onSelect: (index: number) => void
  onActivate: (item: BestMatchItem) => void
  onContextMenu?: SearchResultMenu
  openOnDoubleClick: boolean
  mode: 'compact' | 'grid' | 'standalone'
  /** 当前关键词，用于高亮命中字符。 */
  keyword?: string
  heading?: string
  /** compact 模式结果区的最大高度（CSS 值）；超出后内部滚动，避免面板顶出窗口底部。 */
  maxBodyHeight?: string
  onColumnCountChange?: (columnCount: number) => void
}

/**
 * 名字按打分器的子序列命中高亮（`vscode` → **V**isual **S**tudio **Code**），
 * 路径只高亮字面子串：路径长，几乎总能子序列命中，逐字点亮反而看不出为什么匹配。
 */
function BestMatchLabels({
  name,
  detail,
  keyword,
}: {
  name: string
  detail: string
  keyword: string
}) {
  const nameSegments = useMemo(() => buildFuzzyHighlightSegments(name, keyword), [keyword, name])
  const detailSegments = useMemo(
    () => buildLiteralHighlightSegments(detail, keyword),
    [detail, keyword]
  )

  return (
    <span className="min-w-0 flex-1">
      <HighlightedText
        segments={nameSegments}
        className="block truncate text-sm text-foreground"
        highlightClassName="accent-foreground font-medium"
      />
      <HighlightedText
        segments={detailSegments}
        className="block truncate text-xs text-muted-foreground"
        highlightClassName="font-medium text-foreground/85"
      />
    </span>
  )
}

function iconRequest(item: BestMatchItem) {
  return item.kind === 'file'
    ? { path: item.hit.path, isFolder: item.hit.isFolder }
    : { path: item.icon.target_path || item.icon.path, isFolder: item.icon.item_type === 'folder' }
}

function useBestMatchIcon(items: BestMatchItem[]) {
  const [failedArtwork, setFailedArtwork] = useState(() => new Map<string, string>())
  // Healthy catalog thumbnails need no Shell IPC, even in the shortcut grid.
  const requests = useMemo(
    () =>
      items
        .filter(
          item =>
            item.kind === 'file' ||
            !item.icon.icon_base64 ||
            failedArtwork.get(item.key) === item.icon.icon_base64
        )
        .map(iconRequest),
    [failedArtwork, items]
  )
  const resolve = useVisibleSearchIcons(requests, requests.length > 0)

  return (item: BestMatchItem, size: number) => {
    const { path, isFolder } = iconRequest(item)
    const { iconBase64, fallbackIconBase64 } = resolve(path, isFolder)
    const artwork = item.kind === 'shortcut' ? item.icon.icon_base64 : item.hit.iconBase64
    const Placeholder = isFolder ? Folder : AppWindow
    const shellIcon = (
      <SearchIcon
        src={iconBase64}
        fallbackSrc={fallbackIconBase64}
        className="h-full w-full object-contain"
        fallback={
          item.kind === 'shortcut' ? (
            <Placeholder className="h-5 w-5 text-muted-foreground" />
          ) : null
        }
      />
    )
    return (
      <span
        className="flex shrink-0 items-center justify-center overflow-hidden"
        style={{ width: size, height: size }}
      >
        {artwork ? (
          <SearchIcon
            src={artwork}
            className="h-full w-full object-contain"
            fallback={shellIcon}
            onError={() => {
              if (item.kind === 'shortcut') {
                setFailedArtwork(current => new Map(current).set(item.key, artwork))
              }
            }}
          />
        ) : (
          shellIcon
        )}
      </span>
    )
  }
}

export function ShortcutSearchResults({
  items,
  selectedIndex,
  onSelect,
  onActivate,
  onContextMenu,
  openOnDoubleClick,
  mode,
  keyword = '',
  heading,
  maxBodyHeight,
  onColumnCountChange,
}: ShortcutSearchResultsProps) {
  const { iconSize, titleLineCount } = useIconStore()
  const config = ICON_SIZE_CONFIG[iconSize]
  const singleLineTitle = titleLineCount === 'one'
  const gridRef = useRef<HTMLDivElement | null>(null)
  const isGridMode = mode === 'grid'
  const hasItems = items.length > 0
  const tileWidth = config.containerWidth
  const reportColumnCount = useStableSearchEvent((columnCount: number) => {
    onColumnCountChange?.(columnCount)
  })

  const renderIcon = useBestMatchIcon(items)

  useEffect(() => {
    if (!isGridMode || !hasItems) return

    const element = gridRef.current
    if (!element) return

    const syncColumnCount = () => {
      reportColumnCount(
        resolveShortcutGridColumnCount({ availableWidth: element.clientWidth, tileWidth })
      )
    }

    syncColumnCount()

    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncColumnCount)
    resizeObserver?.observe(element)

    return () => {
      resizeObserver?.disconnect()
    }
  }, [hasItems, isGridMode, reportColumnCount, tileWidth])

  useEffect(() => {
    if (!isGridMode || selectedIndex < 0) return

    gridRef.current
      ?.querySelector<HTMLElement>(`[data-shortcut-index="${selectedIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [isGridMode, selectedIndex])

  if (items.length === 0) return null

  const clickHandlers = (item: BestMatchItem, index: number) =>
    searchResultClickHandlers(
      openOnDoubleClick,
      () => onSelect(index),
      () => onActivate(item),
      mode === 'standalone' && onContextMenu ? event => onContextMenu(event, item) : undefined
    )

  if (!isGridMode) {
    return (
      <section className="shrink-0 border-b border-border/70 pb-2">
        <SearchResultSectionHeader title={translate(heading ?? '最佳匹配')} count={items.length} />
        <NativeScrollArea asChild>
          <div
            className="overflow-auto px-2"
            style={maxBodyHeight ? { maxHeight: maxBodyHeight } : undefined}
          >
            <div className="grid grid-cols-2 gap-1">
              {items.map((item, index) => {
                const row = (
                  <button
                    key={item.key}
                    type="button"
                    aria-current={selectedIndex === index ? 'true' : undefined}
                    className={`flex h-12 min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/45 ${
                      selectedIndex === index
                        ? 'bg-primary/18 ring-1 ring-inset ring-primary/55 dark:bg-primary/24 dark:ring-primary/65'
                        : 'hover:bg-accent/55'
                    }`}
                    title={item.name}
                    onMouseEnter={() => onSelect(index)}
                    {...clickHandlers(item, index)}
                  >
                    {renderIcon(item, 30)}
                    <BestMatchLabels name={item.name} detail={item.detail} keyword={keyword} />
                  </button>
                )

                // Standalone results open the native menu directly on the search window.
                if (mode === 'standalone') return row
                return item.kind === 'shortcut' ? (
                  <IconContextMenu
                    key={item.key}
                    icon={item.icon}
                    variant="search"
                    onOpen={() => onActivate(item)}
                  >
                    {row}
                  </IconContextMenu>
                ) : (
                  <FileResultContextMenu
                    key={item.key}
                    item={item.hit}
                    onOpen={() => onActivate(item)}
                  >
                    {row}
                  </FileResultContextMenu>
                )
              })}
            </div>
          </div>
        </NativeScrollArea>
      </section>
    )
  }

  return (
    <NativeScrollArea asChild>
      <div className="search-results-body-max-height overflow-auto px-4 py-4">
        <div
          ref={gridRef}
          className="grid justify-start gap-y-5"
          style={{
            columnGap: SHORTCUT_GRID_COLUMN_GAP,
            gridTemplateColumns: `repeat(auto-fill, ${tileWidth}px)`,
          }}
        >
          {items.map((item, index) =>
            item.kind !== 'shortcut' ? null : (
              <IconContextMenu
                key={item.key}
                icon={item.icon}
                variant="search"
                onOpen={() => onActivate(item)}
              >
                <button
                  type="button"
                  data-shortcut-index={index}
                  aria-current={selectedIndex === index ? 'true' : undefined}
                  className={`group relative flex cursor-pointer flex-col items-center gap-2 rounded-lg border-none p-3 shadow-none ${
                    selectedIndex === index
                      ? 'bg-primary/12 ring-1 ring-primary/40 dark:bg-primary/18 dark:ring-primary/45'
                      : 'bg-transparent hover:bg-accent/60 active:bg-accent'
                  }`}
                  style={{ width: config.containerWidth }}
                  title={item.name}
                  onMouseEnter={() => onSelect(index)}
                  {...clickHandlers(item, index)}
                >
                  {renderIcon(item, config.imgSize)}
                  <HighlightedText
                    segments={buildFuzzyHighlightSegments(item.name, keyword)}
                    className={`text-center text-[11px] leading-[15px] ${
                      selectedIndex === index ? 'accent-foreground' : 'text-foreground'
                    }`}
                    highlightClassName="accent-foreground font-medium"
                    style={{
                      // 标题不受磁贴左右 padding 限制，和 hover 背景保持同宽。
                      width: config.containerWidth,
                      maxWidth: config.containerWidth,
                      marginInline: -12,
                      flexShrink: 0,
                      display: singleLineTitle ? 'block' : '-webkit-box',
                      WebkitLineClamp: singleLineTitle ? 1 : 2,
                      WebkitBoxOrient: singleLineTitle ? undefined : 'vertical',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: singleLineTitle ? 'nowrap' : 'normal',
                      overflowWrap: 'anywhere',
                    }}
                  />
                </button>
              </IconContextMenu>
            )
          )}
        </div>
      </div>
    </NativeScrollArea>
  )
}
