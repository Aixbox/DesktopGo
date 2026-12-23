import { memo } from 'react'
import { parseEverythingHighlightedText } from '@/lib/search/highlight'
import type { SearchHit } from '@/lib/search/types'
import { FileResultContextMenu } from './FileResultContextMenu'
import { HighlightedText } from './HighlightedText'
import { searchResultClickHandlers, type SearchResultMenu } from './searchResultClick'
import { SearchIcon } from './SearchIcon'

function EverythingHighlightedText({
  highlightedText,
  fallbackText,
  className,
  highlightClassName,
}: {
  highlightedText: string
  fallbackText: string
  className: string
  highlightClassName: string
}) {
  return (
    <HighlightedText
      segments={parseEverythingHighlightedText(highlightedText, fallbackText)}
      className={className}
      highlightClassName={highlightClassName}
    />
  )
}

interface SearchResultRowProps {
  index: number
  item: SearchHit
  top: number
  height: number
  iconBase64: string
  fallbackIconBase64: string
  selected: boolean
  openOnDoubleClick: boolean
  onSelect: (index: number) => void
  onHover: (index: number) => void
  onActivate: (item: SearchHit) => void
  onContextMenu?: SearchResultMenu
}

export const SearchResultRow = memo(function SearchResultRow({
  index,
  item,
  top,
  height,
  iconBase64,
  fallbackIconBase64,
  selected,
  openOnDoubleClick,
  onSelect,
  onHover,
  onActivate,
  onContextMenu,
}: SearchResultRowProps) {
  const shellIcon = (
    <SearchIcon
      src={iconBase64}
      fallbackSrc={fallbackIconBase64}
      alt={item.name || item.path}
      className="h-7 w-7 object-contain"
      fallback={<span aria-hidden="true" className="h-7 w-7 rounded bg-muted/45" />}
    />
  )
  const button = (
    <button
      type="button"
      aria-current={selected ? 'true' : undefined}
      className={`relative z-10 flex h-full w-full items-center gap-3 rounded-lg py-2 pl-4 pr-5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/45 ${
        selected ? '' : 'hover:bg-accent/55'
      }`}
      onMouseEnter={() => onHover(index)}
      {...searchResultClickHandlers(
        openOnDoubleClick,
        () => onSelect(index),
        () => onActivate(item),
        onContextMenu && (event => onContextMenu(event, item))
      )}
    >
      <span
        key={item.path}
        className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden"
      >
        {item.iconBase64 ? (
          <SearchIcon
            src={item.iconBase64}
            alt={item.name || item.path}
            className="h-7 w-7 object-contain"
            fallback={shellIcon}
          />
        ) : (
          shellIcon
        )}
      </span>

      <span className="min-w-0 flex-1">
        <EverythingHighlightedText
          highlightedText={item.highlightedName}
          fallbackText={item.name || item.path}
          className="block truncate text-sm text-foreground"
          highlightClassName="accent-foreground font-medium"
        />
        <EverythingHighlightedText
          highlightedText={item.highlightedPath}
          fallbackText={item.parent}
          className="block truncate text-xs text-muted-foreground"
          highlightClassName="font-medium text-foreground/85"
        />
      </span>
    </button>
  )
  return (
    <div
      className="absolute left-0 right-0 py-1"
      style={{
        height,
        transform: `translate3d(0, ${top}px, 0)`,
        contain: 'layout paint style',
      }}
    >
      {onContextMenu ? (
        button
      ) : (
        <FileResultContextMenu item={item} onOpen={() => onActivate(item)}>
          {button}
        </FileResultContextMenu>
      )}
    </div>
  )
})

export function SearchResultPlaceholder({ top, height }: { top: number; height: number }) {
  return (
    <div
      aria-hidden="true"
      className="absolute left-0 right-0 flex items-center gap-3 py-1 pl-4 pr-5"
      style={{
        height,
        transform: `translate3d(0, ${top}px, 0)`,
        contain: 'layout paint style',
      }}
    >
      <span className="h-7 w-7 shrink-0 rounded bg-muted/60" />
      <span className="min-w-0 flex-1 space-y-2">
        <span className="block h-3 w-2/5 rounded-sm bg-muted/65" />
        <span className="block h-2.5 w-3/5 rounded-sm bg-muted/45" />
      </span>
    </div>
  )
}
