import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { SearchResultRow } from '@/components/search/SearchResultRow'
import { useVisibleSearchIcons } from '@/components/search/useVisibleSearchIcons'
import { useI18n } from '@/lib/i18n'
import { useSearch } from '@/lib/search/useSearch'
import type { SearchHit } from '@/lib/search/types'
import { mapSearchResultToDialogDirectory } from '@/fileDialogSearchPolicy'

interface DialogSession {
  sessionId: number
  kind: 'open' | 'save' | 'folder'
}

const sessionEvent = 'desktopgo:file-dialog-session'
const rowHeight = 44
const resultLimit = 24
const dialogLabels = { open: '打开', save: '另存为', folder: '选择文件夹' }

type SearchState = ReturnType<typeof useSearch>

export function FileDialogSearch() {
  const [session, setSession] = useState<DialogSession | null>(null)
  const current = useRef<number | null>(null)

  useEffect(() => {
    let disposed = false
    let receivedEvent = false
    let unlisten: (() => void) | undefined
    const update = (next: DialogSession | null) => {
      current.current = next?.sessionId ?? null
      setSession(next)
    }
    void listen<DialogSession | null>(
      sessionEvent,
      event => {
        if (disposed) return
        receivedEvent = true
        update(event.payload)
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

function visibleResults(search: SearchState) {
  const rows: SearchHit[] = []
  if (
    !search.isKeywordCommitted ||
    !search.resultKeyword ||
    search.resultKeyword !== search.keyword.trim() ||
    search.loading ||
    search.searchPending ||
    search.error
  )
    return rows
  for (let index = 0; index < Math.min(search.totalResults, resultLimit); index += 1) {
    const hit = search.getItemAt(index)
    if (!hit) break
    rows.push(hit)
  }
  return rows
}

function handleSearchKey(
  event: KeyboardEvent<HTMLInputElement>,
  search: SearchState,
  rows: SearchHit[],
  activate: (item: SearchHit) => void
) {
  if (event.nativeEvent.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter') {
    event.preventDefault()
    if (event.repeat) return
    if (!search.isKeywordCommitted) {
      search.submitSearch()
    } else if (rows[search.selectedIndex]) {
      activate(rows[search.selectedIndex])
    }
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  if (!rows.length) return
  const down = event.key === 'ArrowDown'
  const index = search.selectedIndex
  if (index < 0 || index >= rows.length) {
    search.setSelectedIndex(down ? 0 : rows.length - 1)
    return
  }
  search.setSelectedIndex((index + (down ? 1 : -1) + rows.length) % rows.length)
}

function DialogSearchForm({
  session,
  isCurrent,
}: {
  session: DialogSession
  isCurrent: () => boolean
}) {
  const { t } = useI18n()
  const search = useSearch()
  const navigation = useDialogNavigation(session, isCurrent)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLElement>(null)
  const rows = visibleResults(search)
  const expanded = Boolean(search.keyword.trim())

  useEffect(() => {
    // The first layout also signals that the input is mounted. A repeated session
    // event retries this acknowledgement if the initial IPC call failed.
    void invoke('set_file_dialog_search_expanded', {
      sessionId: session.sessionId,
      expanded,
    }).catch(error => console.error('Failed to update file dialog search layout:', error))
  }, [expanded, session])

  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [search.selectedIndex, rows.length])

  const activate = (item: SearchHit) => {
    if (input.current?.value.trim() !== search.resultKeyword || !rows.includes(item)) return
    void navigation.navigate(item)
  }
  return (
    <main className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex h-[40px] shrink-0 items-center gap-3 border-b border-border px-4">
        <Search aria-hidden="true" className="size-4 text-muted-foreground" />
        <Input
          ref={input}
          value={search.keyword}
          onChange={event => {
            navigation.reset()
            search.setKeyword(event.target.value)
          }}
          onKeyDown={event => handleSearchKey(event, search, rows, activate)}
          aria-label={t('搜索文件、文件夹和应用...')}
          placeholder={t('搜索文件、文件夹和应用...')}
          className="h-8 min-w-0 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
        />
        <span className="text-xs text-muted-foreground">{t(dialogLabels[session.kind])}</span>
      </header>
      {expanded && (
        <section
          ref={list}
          className="min-h-0 flex-1 overflow-y-auto px-2 [&_[aria-current=true]]:bg-accent"
          aria-label={t('搜索结果')}
        >
          <DialogResults search={search} rows={rows} activate={activate} />
        </section>
      )}
      {navigation.status && (
        <p role="status" className="shrink-0 truncate px-3 text-xs text-muted-foreground">
          {t(navigation.status)}
        </p>
      )}
    </main>
  )
}

function DialogResults({
  search,
  rows,
  activate,
}: {
  search: SearchState
  rows: SearchHit[]
  activate: (item: SearchHit) => void
}) {
  const { t } = useI18n()
  const resolveIcon = useVisibleSearchIcons(rows, rows.length > 0)
  if (!search.isKeywordCommitted) return <p className="p-3 text-sm">{t('按 Enter 搜索')}</p>
  if (search.searchPending || search.loading) return <p className="p-3 text-sm">{t('搜索中...')}</p>
  if (search.error)
    return (
      <p role="alert" className="p-3 text-sm text-destructive">
        {search.error}
      </p>
    )
  if (!rows.length) return <p className="p-3 text-sm">{t('没有匹配结果')}</p>
  return (
    <div className="relative" style={{ height: rows.length * rowHeight }}>
      {rows.map((item, index) => (
        <SearchResultRow
          key={item.path}
          index={index}
          item={item}
          top={index * rowHeight}
          height={rowHeight}
          iconBase64={item.iconBase64 || resolveIcon(item.path, item.isFolder)}
          selected={search.selectedIndex === index}
          openOnDoubleClick={false}
          onSelect={search.setSelectedIndex}
          onHover={search.setSelectedIndex}
          onActivate={activate}
        />
      ))}
    </div>
  )
}
