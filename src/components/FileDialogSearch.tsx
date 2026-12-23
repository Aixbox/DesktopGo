import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { SearchResultsList } from '@/components/search/SearchResultsList'
import { useI18n } from '@/lib/i18n'
import { useSearch } from '@/lib/search/useSearch'
import type { SearchHit } from '@/lib/search/types'
import { mapSearchResultToDialogDirectory } from '@/fileDialogSearchPolicy'

interface DialogSession {
  sessionId: number
  kind: 'open' | 'save' | 'folder'
}

interface DialogDirection {
  sessionId: number
  opensUp: boolean
}

const sessionEvent = 'desktopgo:file-dialog-session'
const dialogLabels = { open: '打开', save: '另存为', folder: '选择文件夹' }

type SearchState = ReturnType<typeof useSearch>

export function FileDialogSearch() {
  const [session, setSession] = useState<DialogSession | null>(null)
  const [direction, setDirection] = useState<DialogDirection>()
  const current = useRef<number | null>(null)

  useEffect(() => {
    let disposed = false
    let receivedEvent = false
    let unlisten: (() => void) | undefined
    const update = (next: DialogSession | null) => {
      current.current = next?.sessionId ?? null
      setSession(next)
    }
    void listen<DialogSession | DialogDirection | null>(
      sessionEvent,
      ({ payload }) => {
        if (disposed) return
        if (payload && 'opensUp' in payload) {
          // Apply a flip in the same turn as the native move. It must never
          // mount a form or supersede a pending initial session read.
          if (payload.sessionId === current.current) flushSync(() => setDirection(payload))
          return
        }
        receivedEvent = true
        update(payload)
      },
      { target: 'file-dialog-search' }
    )
      .then(async stop => {
        if (disposed) return stop()
        unlisten = stop
        const initial = await invoke<DialogSession | null>('get_file_dialog_search_session')
        if (!disposed && !receivedEvent) update(initial)
      })
      .catch(() => {
        if (!disposed && !receivedEvent) update(null)
      })
    return () => {
      disposed = true
      current.current = null
      unlisten?.()
    }
  }, [])

  return (
    session && (
      <DialogSearchForm
        key={session.sessionId}
        session={session}
        opensUp={direction?.sessionId === session.sessionId && direction.opensUp}
        isCurrent={() => current.current === session.sessionId}
      />
    )
  )
}

function useDialogNavigation(session: DialogSession, isCurrent: () => boolean) {
  const [status, setStatus] = useState('')
  const inFlight = useRef(false)
  const generation = useRef(0)

  const reset = () => {
    generation.current += 1
    setStatus('')
  }
  const navigate = async (item: SearchHit) => {
    if (inFlight.current || !isCurrent()) return
    const targetDirectory = mapSearchResultToDialogDirectory(item.path, item.isFolder, item.parent)
    if (!targetDirectory) return setStatus('无法确定目标文件夹')
    const request = generation.current
    const current = () => isCurrent() && request === generation.current
    inFlight.current = true
    setStatus('正在切换文件夹...')
    try {
      const result = await invoke<string>('navigate_file_dialog_directory', {
        sessionId: session.sessionId,
        targetDirectory,
      })
      if (!current()) return
      if (result === 'navigated') {
        setStatus(session.kind === 'save' ? '已切换文件夹，请在原窗口确认保存' : '已切换文件夹')
      } else if (result === 'copy-path') {
        try {
          await navigator.clipboard.writeText(targetDirectory)
          if (current()) setStatus('无法验证目录切换，已复制文件夹路径')
        } catch {
          if (current()) setStatus('无法验证目录切换，复制路径失败')
        }
      } else {
        setStatus('当前对话框不可用')
      }
    } catch {
      if (current()) setStatus('当前对话框不可用')
    } finally {
      inFlight.current = false
    }
  }
  return { status, reset, navigate }
}

function currentResultCount(search: SearchState) {
  if (
    !search.isKeywordCommitted ||
    !search.resultKeyword ||
    search.resultKeyword !== search.keyword.trim() ||
    search.loading ||
    search.searchPending ||
    search.error
  )
    return 0
  return search.totalResults
}

function handleSearchKey(
  event: KeyboardEvent<HTMLInputElement>,
  search: SearchState,
  count: number,
  activate: (item: SearchHit) => void
) {
  if (event.nativeEvent.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter') {
    event.preventDefault()
    if (event.repeat) return
    if (!search.isKeywordCommitted) {
      search.submitSearch()
    } else if (search.selectedIndex >= 0 && search.selectedIndex < count) {
      const item = search.getItemAt(search.selectedIndex)
      if (item) activate(item)
    }
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  if (!count) return
  const down = event.key === 'ArrowDown'
  const index = search.selectedIndex
  if (index < 0 || index >= count) {
    search.setSelectedIndex(down ? 0 : count - 1)
    return
  }
  search.setSelectedIndex((index + (down ? 1 : -1) + count) % count)
}

function DialogSearchForm({
  session,
  opensUp,
  isCurrent,
}: {
  session: DialogSession
  opensUp: boolean
  isCurrent: () => boolean
}) {
  const { t } = useI18n()
  const search = useSearch({ fileDialog: true })
  const navigation = useDialogNavigation(session, isCurrent)
  const input = useRef<HTMLInputElement>(null)
  const count = currentResultCount(search)
  const expanded = Boolean(search.keyword.trim())

  useEffect(() => {
    // The first layout also signals that the input is mounted. A repeated session
    // event retries this acknowledgement if the initial IPC call failed.
    void invoke('set_file_dialog_search_expanded', {
      sessionId: session.sessionId,
      expanded,
    }).catch(error => console.error('Failed to update file dialog search layout:', error))
  }, [expanded, session])

  const activate = (item: SearchHit) => {
    if (!count || input.current?.value.trim() !== search.resultKeyword) return
    void navigation.navigate(item)
  }
  return (
    <main
      className={`file-dialog-search flex h-full min-h-0 bg-background text-foreground ${
        opensUp ? 'flex-col-reverse' : 'flex-col'
      }`}
    >
      <header className="flex h-[44px] shrink-0 items-center gap-3 px-4">
        <Search aria-hidden="true" className="size-4 text-muted-foreground" />
        <Input
          ref={input}
          value={search.keyword}
          onChange={event => {
            navigation.reset()
            search.setKeyword(event.target.value)
          }}
          onKeyDown={event => handleSearchKey(event, search, count, activate)}
          aria-label={t('搜索文件、文件夹和应用...')}
          placeholder={t('搜索文件、文件夹和应用...')}
          className="h-8 min-w-0 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
        />
        <span className="text-xs text-muted-foreground">{t(dialogLabels[session.kind])}</span>
      </header>
      {expanded && (
        <section
          className={`flex min-h-0 flex-1 flex-col overflow-hidden border-border ${
            opensUp ? 'border-b' : 'border-t'
          }`}
          aria-label={t('搜索结果')}
          onMouseDown={event => {
            if (event.button === 0 && (event.target as Element).closest('button'))
              event.preventDefault()
          }}
        >
          <div className="min-h-0 flex-1 overflow-hidden px-2">
            <DialogResults search={search} count={count} activate={activate} />
          </div>
          {navigation.status && (
            <p role="status" className="shrink-0 truncate px-3 text-xs text-muted-foreground">
              {t(navigation.status)}
            </p>
          )}
        </section>
      )}
    </main>
  )
}

function DialogResults({
  search,
  count,
  activate,
}: {
  search: SearchState
  count: number
  activate: (item: SearchHit) => void
}) {
  const { t } = useI18n()
  if (!search.isKeywordCommitted) return <p className="p-3 text-sm">{t('按 Enter 搜索')}</p>
  if (search.searchPending || search.loading) return <p className="p-3 text-sm">{t('搜索中...')}</p>
  if (search.error)
    return (
      <p role="alert" className="p-3 text-sm text-destructive">
        {search.error}
      </p>
    )
  if (!count) return <p className="p-3 text-sm">{t('没有匹配结果')}</p>
  return (
    <SearchResultsList
      key={search.resultKeyword}
      visible
      loading={search.loading}
      loadingMore={search.loadingMore}
      totalResults={count}
      loadedCount={search.loadedCount}
      pageSize={search.settings.maxResultsPerPage}
      getItemAt={search.getItemAt}
      selectedIndex={search.selectedIndex}
      onVisibleRangeChange={search.setVisibleRange}
      onSelect={search.setSelectedIndex}
      openOnDoubleClick={false}
      onActivate={activate}
    />
  )
}
