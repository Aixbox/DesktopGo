import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/lib/i18n'
import type { BestMatchItem } from '@/lib/search/bestMatch'
import type { SearchHit } from '@/lib/search/types'
import { useSearchWindowResults } from './useSearchWindowResults'
import { SearchResultsList } from './SearchResultsList'
import { ShortcutSearchResults } from './ShortcutSearchResults'
import { useStableSearchEvent } from './useStableSearchEvent'
import type { SearchResultMenu } from './searchResultClick'

function shellMenuEntry(item: SearchHit | BestMatchItem) {
  if (!('kind' in item)) return { path: item.path }
  if (item.kind === 'file') return { path: item.hit.path }
  const { icon } = item
  if (icon.hiddenEntry) return
  return { path: icon.shell_path || icon.path, iconId: icon.id }
}

export default function SearchWindow() {
  const [session, setSession] = useState<number | null>(null)
  const generation = useRef(0)
  const closing = useRef(false)
  useEffect(() => {
    let disposed = false
    const listeners: (() => void)[] = []
    const open = async () => {
      if (disposed) return
      const requested = await invoke<number | null>('take_search_window_request')
      if (disposed || requested === null || requested <= generation.current) return
      generation.current = requested
      closing.current = false
      setSession(requested)
    }
    const initialize = async () => {
      const current = getCurrentWindow()
      // Subscribe before claiming: a shortcut can cancel a reveal while its IPC is in flight.
      const stopClosed = await current.listen<number>('search:closed', ({ payload }) => {
        if (disposed || payload < generation.current) return
        generation.current = payload
        closing.current = true
        setSession(null)
      })
      if (disposed) return stopClosed()
      listeners.push(stopClosed)
      const stopOpen = await current.listen('search:open', () => {
        void open().catch(error => console.error('Failed to open search:', error))
      })
      if (disposed) return stopOpen()
      listeners.push(stopOpen)
      await open()
    }
    void initialize().catch(error => console.error('Failed to initialize search window:', error))
    return () => {
      disposed = true
      listeners.forEach(stop => stop())
    }
  }, [])

  function dismiss() {
    if (generation.current !== session || closing.current) return
    closing.current = true
    void invoke('hide_search_window', { session })
      .then(() => setSession(current => (current === session ? null : current)))
      .catch(error => {
        if (generation.current === session) closing.current = false
        console.error('Failed to hide search:', error)
      })
  }

  return session === null ? null : (
    <SearchSession key={session} session={session} dismiss={dismiss} />
  )
}

function SearchSession({ session, dismiss }: { session: number; dismiss: () => void }) {
  const { t } = useI18n()
  const input = useRef<HTMLInputElement>(null)
  const results = useSearchWindowResults(dismiss)
  const expanded = Boolean(results.search.keyword.trim())
  const wasExpanded = useRef(false)
  const shown = useRef(false)
  const menuOpen = useRef(false)

  const checkFocus = useStableSearchEvent(async (restoreInput: boolean) => {
    if (!shown.current || menuOpen.current) return
    try {
      const active = await invoke<boolean>('check_search_window_focus', { session, restoreInput })
      if (!shown.current || menuOpen.current) return
      if (!active) dismiss()
      else if (restoreInput) input.current?.focus({ preventScroll: true })
    } catch (error) {
      console.error('Failed to check search window focus:', error)
    }
  })

  const openMenu: SearchResultMenu = useStableSearchEvent(async (event, item) => {
    const entry = shellMenuEntry(item)
    if (!entry?.path.trim() || menuOpen.current) return
    const keyword = results.search.keyword

    // Capture the client point before validation, including WebView zoom and monitor DPI.
    const anchor = {
      x: Math.round(event.clientX * window.devicePixelRatio),
      y: Math.round(event.clientY * window.devicePixelRatio),
    }
    menuOpen.current = true
    let executed = false
    try {
      const verb = await invoke<string | null>('show_shell_context_menu', {
        ...entry,
        anchor,
        revealLabel: t('打开所在文件夹'),
      })
      executed = verb !== null
    } catch (error) {
      console.error('Failed to show search result menu:', error)
    } finally {
      menuOpen.current = false
    }
    if (executed && input.current?.value === keyword) dismiss()
    else await checkFocus(!executed)
  })

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    let deactivated = false
    void getCurrentWindow()
      .listen<number>('search:deactivated', ({ payload }) => {
        if (disposed || payload !== session) return
        deactivated = true
        checkFocus(false)
      })
      .then(async stop => {
        if (disposed) return stop()
        unlisten = stop
        const revealed = await invoke<boolean>('show_search_window', { session })
        if (disposed || !revealed) return
        shown.current = true
        if (deactivated) checkFocus(true)
        else input.current?.focus({ preventScroll: true })
      })
      .catch(error => console.error('Failed to show search:', error))
    return () => {
      disposed = true
      shown.current = false
      unlisten?.()
    }
  }, [checkFocus, session])

  useEffect(() => {
    if (wasExpanded.current === expanded) return
    wasExpanded.current = expanded
    void invoke('set_search_window_expanded', { session, expanded }).catch(error =>
      console.error('Failed to resize search:', error)
    )
  }, [expanded, session])

  function handleKey(event: KeyboardEvent<HTMLElement>) {
    if (menuOpen.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') {
      event.preventDefault()
      dismiss()
    } else if (event.target === input.current) {
      results.navigate(event, input.current)
    }
  }

  return (
    <main className="flex h-full flex-col bg-background text-foreground" onKeyDown={handleKey}>
      <div className="flex h-[52px] shrink-0 items-center gap-3 px-4 focus-within:text-primary">
        <Search aria-hidden="true" className="size-5 shrink-0" />
        <Input
          ref={input}
          autoFocus
          aria-label={t('搜索应用和文件')}
          placeholder={t('搜索文件、文件夹和应用...')}
          autoComplete="off"
          spellCheck={false}
          value={results.search.keyword}
          onChange={event => results.changeKeyword(event.target.value)}
          className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-lg text-foreground focus-visible:ring-0"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t('关闭窗口')}
          onClick={dismiss}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {expanded && <Results results={results} onContextMenu={openMenu} />}
    </main>
  )
}

function Results({
  results,
  onContextMenu,
}: {
  results: ReturnType<typeof useSearchWindowResults>
  onContextMenu: SearchResultMenu
}) {
  const { t } = useI18n()
  const { search, matches, fileCount, selectedFile, selectedMatch } = results
  const hasResults = matches.length > 0 || fileCount > 0
  const pending = search.searchPending || search.loading
  const status = !search.isKeywordCommitted
    ? t('按 Enter 搜索')
    : pending
      ? t('搜索中...')
      : search.error || (!hasResults && t('没有匹配结果'))

  return (
    <section
      aria-label={t('搜索结果')}
      className="flex min-h-0 flex-1 flex-col border-t border-border/70"
      onMouseDown={event => {
        if ((event.target as Element).closest('button')) event.preventDefault()
      }}
    >
      {matches.length > 0 && (
        <ShortcutSearchResults
          mode="standalone"
          keyword={search.keyword.trim()}
          items={matches}
          selectedIndex={selectedMatch}
          onSelect={results.selectMatch}
          onActivate={results.activateBestMatch}
          onContextMenu={onContextMenu}
          openOnDoubleClick={search.settings.openOnDoubleClick}
        />
      )}
      {fileCount > 0 && (
        <div className="min-h-0 flex-1">
          <SearchResultsList
            visible
            loading={search.loading}
            loadingMore={search.loadingMore}
            totalResults={fileCount}
            loadedCount={search.loadedCount}
            pageSize={search.settings.maxResultsPerPage}
            getItemAt={search.getItemAt}
            selectedIndex={selectedFile}
            onVisibleRangeChange={search.setVisibleRange}
            onSelect={results.selectFile}
            openOnDoubleClick={search.settings.openOnDoubleClick}
            onActivate={item => void results.launchSearchItem(item.path)}
            onContextMenu={onContextMenu}
          />
        </div>
      )}
      {status && (
        <p role="status" className="px-4 py-3 text-sm text-muted-foreground">
          {status}
        </p>
      )}
      {hasResults && (
        <p className="mt-auto border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
          {search.settings.openOnDoubleClick ? t('单击选中，双击打开') : t('单击打开')}
        </p>
      )}
    </section>
  )
}
