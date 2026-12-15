import type { KeyboardEvent, RefObject } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { translate } from '@/lib/i18n'
import type { SearchFilterDefinition } from '@/lib/search/filters'
import type { SearchDefaultFilter } from '@/lib/search/settings'
import type { SearchSource } from '@/lib/search/scope'
import { SearchFloatingMenu } from '@/components/search/SearchFloatingMenu'

interface LaunchpadSearchBarProps {
  searchSource: SearchSource
  keyword: string
  inputRef: RefObject<HTMLInputElement | null>
  onKeywordChange: (value: string) => void
  onInputFocus: () => void
  onInputKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
  filterButtonRef: RefObject<HTMLButtonElement | null>
  filterMenuRef: RefObject<HTMLDivElement | null>
  isFilterMenuOpen: boolean
  onFilterToggle: () => void
  filterOptions: SearchFilterDefinition[]
  filter: SearchDefaultFilter
  selectedFilterLabel: string
  onFilterSelect: (value: SearchDefaultFilter) => void
}

/**
 * 搜索栏：输入框 + 文件筛选下拉菜单。
 * 快捷方式来源（`icons`）没有文件筛选，只渲染输入框。
 */
export function LaunchpadSearchBar({
  searchSource,
  keyword,
  inputRef,
  onKeywordChange,
  onInputFocus,
  onInputKeyDown,
  filterButtonRef,
  filterMenuRef,
  isFilterMenuOpen,
  onFilterToggle,
  filterOptions,
  filter,
  selectedFilterLabel,
  onFilterSelect,
}: LaunchpadSearchBarProps) {
  const filterLabel = filter === 'all' ? translate('全部类型') : selectedFilterLabel
  const filterDescription = `${translate('文件类型')} · ${filterLabel}`

  return (
    <div className="launchpad-search-bar launchpad-glass-panel launchpad-material-surface relative flex h-11 w-full items-center overflow-hidden rounded-full text-foreground/90">
      <input
        ref={inputRef}
        data-search-placeholder
        type="text"
        value={keyword}
        onChange={e => onKeywordChange(e.target.value)}
        onFocus={onInputFocus}
        onKeyDown={onInputKeyDown}
        placeholder={
          searchSource === 'all'
            ? translate('搜索应用、快捷入口、文件和文件夹...')
            : searchSource === 'everything'
              ? translate('搜索文件和文件夹...')
              : translate('搜索快捷入口...')
        }
        aria-label={
          searchSource === 'all'
            ? translate('搜索全部内容')
            : searchSource === 'everything'
              ? translate('搜索文件')
              : translate('搜索快捷入口')
        }
        className="launchpad-search-input h-full min-w-0 flex-1 appearance-none border-0 bg-transparent px-4 text-sm text-inherit shadow-none outline-none placeholder:text-current/75"
      />

      {searchSource !== 'icons' ? (
        <>
          <button
            ref={filterButtonRef}
            data-search-placeholder
            type="button"
            aria-label={filterDescription}
            aria-expanded={isFilterMenuOpen}
            title={filterDescription}
            className="launchpad-search-filter group relative inline-flex h-full max-w-[45%] shrink-0 cursor-pointer items-center gap-1.5 bg-transparent pl-3.5 pr-4 text-sm font-normal text-inherit transition-colors before:absolute before:left-0 before:h-4 before:border-l before:border-current/25 hover:bg-current/5 focus-visible:outline-none focus-visible:underline focus-visible:underline-offset-4 aria-expanded:bg-current/10"
            onClick={onFilterToggle}
          >
            <span className="truncate">{filterLabel}</span>
            <ChevronDown
              aria-hidden="true"
              className="size-3.5 shrink-0 group-aria-expanded:rotate-180 motion-safe:transition-transform"
            />
          </button>

          <SearchFloatingMenu
            open={isFilterMenuOpen}
            triggerRef={filterButtonRef}
            menuRef={filterMenuRef}
            width={192}
            align="end"
            className="launchpad-glass-panel-strong overflow-hidden rounded-xl shadow-xl"
            contentClassName="p-1.5"
          >
            {filterOptions.map(entry => (
              <button
                key={entry.value}
                type="button"
                aria-pressed={filter === entry.value}
                className={`flex w-full items-center justify-between rounded-sm px-3 py-2 text-sm transition ${
                  filter === entry.value
                    ? 'bg-accent text-foreground'
                    : 'text-foreground/70 hover:bg-accent hover:text-foreground'
                }`}
                onClick={() => onFilterSelect(entry.value)}
              >
                <span>{entry.label}</span>
                {filter === entry.value ? <Check className="accent-foreground h-4 w-4" /> : null}
              </button>
            ))}
          </SearchFloatingMenu>
        </>
      ) : null}
    </div>
  )
}
