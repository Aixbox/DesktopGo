import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { translate, useI18n } from '@/lib/i18n'
import { findSettingsSearchResults, type SettingsSearchResult } from './settingsSearchCatalog'
import { getSettingsSearchKeyAction } from './settingsSearchInteraction'

interface SettingsSearchProps {
  onSelect: (result: SettingsSearchResult) => void
}

export function SettingsSearch({ onSelect }: SettingsSearchProps) {
  const { language } = useI18n()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const listId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const results = findSettingsSearchResults(query, language)
  const isOpen = query.trim().length > 0
  const activeDescendant = results.length > 0 ? `${listId}-${activeIndex}` : undefined

  useEffect(() => {
    const handleWindowShortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    }
    window.addEventListener('keydown', handleWindowShortcut)
    return () => window.removeEventListener('keydown', handleWindowShortcut)
  }, [])

  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setQuery('')
    }
    window.addEventListener('pointerdown', dismissOutside)
    return () => window.removeEventListener('pointerdown', dismissOutside)
  }, [])

  const chooseResult = (result: SettingsSearchResult) => {
    onSelect(result)
    setQuery('')
    setActiveIndex(0)
    window.requestAnimationFrame(() => inputRef.current?.blur())
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const keyResult = getSettingsSearchKeyAction({
      key: event.key,
      activeIndex,
      resultCount: results.length,
    })
    if (keyResult.action === 'dismiss') {
      event.preventDefault()
      setQuery('')
      return
    }
    if (keyResult.action === 'move') {
      event.preventDefault()
      setActiveIndex(keyResult.activeIndex)
      return
    }
    if (keyResult.action === 'choose' && results[keyResult.activeIndex]) {
      event.preventDefault()
      chooseResult(results[keyResult.activeIndex])
    }
  }

  return (
    <div ref={rootRef} className="relative mb-3 px-0.5">
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          ref={inputRef}
          value={query}
          onChange={event => {
            setQuery(event.currentTarget.value)
            setActiveIndex(0)
          }}
          onKeyDown={handleKeyDown}
          role="combobox"
          aria-label={translate('搜索设置', undefined, language)}
          aria-expanded={isOpen}
          aria-controls={listId}
          aria-activedescendant={activeDescendant}
          aria-autocomplete="list"
          aria-keyshortcuts="ArrowDown ArrowUp Enter Escape"
          placeholder={translate('搜索设置…', undefined, language)}
          className="h-9 pl-8 pr-2 text-xs"
        />
      </div>

      {isOpen ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={translate('设置搜索结果', undefined, language)}
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-80 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg"
        >
          {results.length === 0 ? (
            <li role="status" className="px-3 py-3 text-center text-xs text-muted-foreground">
              {translate('没有匹配的设置', undefined, language)}
            </li>
          ) : (
            results.map((result, index) => {
              const label = language === 'zh' ? result.setting.label : result.setting.englishLabel
              const section = language === 'zh' ? result.sectionLabel : result.sectionEnglishLabel
              return (
                <li
                  key={result.setting.id}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  onMouseEnter={() => setActiveIndex(index)}
                  onPointerDown={event => event.preventDefault()}
                  onClick={() => chooseResult(result)}
                  className={cn(
                    'flex cursor-pointer flex-col gap-0.5 rounded-md px-3 py-2 text-xs',
                    index === activeIndex
                      ? 'bg-accent text-accent-foreground'
                      : 'text-foreground hover:bg-accent/60'
                  )}
                >
                  <span className="font-medium">{label}</span>
                  <span className="text-[11px] text-muted-foreground">{section}</span>
                </li>
              )
            })
          )}
        </ul>
      ) : null}
    </div>
  )
}
