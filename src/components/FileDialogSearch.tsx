import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Search, TriangleAlert } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { SearchResultRow } from '@/components/search/SearchResultRow'
import { useVisibleSearchIcons } from '@/components/search/useVisibleSearchIcons'
import { useSearch } from '@/lib/search/useSearch'
import type { SearchHit } from '@/lib/search/types'
import { mapSearchResultToDialogDirectory } from '@/fileDialogSearchPolicy'

interface DialogSession {
  hwnd: number
  processId: number
  kind: 'open' | 'save' | 'folder'
}

const sessionEvent = 'desktopgo:file-dialog-session'

export function FileDialogSearch() {
  const [session, setSession] = useState<DialogSession | null>(null)
  const [status, setStatus] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const sessionRef = useRef<DialogSession | null>(null)
  const sessionGenerationRef = useRef(0)
  const search = useSearch({ enabled: session !== null })
  const { clear: clearSearch } = search
  const results: SearchHit[] = []
  const count = Math.min(search.totalResults || search.loadedCount, 24)
  for (let index = 0; index < count; index += 1) {
    const item = search.getItemAt(index)
    if (item) results.push(item)
  }
  const resolveSearchIcon = useVisibleSearchIcons(
    results.map(item => ({ path: item.path, isFolder: item.isFolder })),
    session !== null
  )

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    void listen<DialogSession | null>(sessionEvent, event => {
      if (disposed) return
      const previous = sessionRef.current
      const next = event.payload
      if (
        previous?.hwnd !== next?.hwnd ||
        previous?.processId !== next?.processId ||
        previous?.kind !== next?.kind
      ) {
        sessionGenerationRef.current += 1
        sessionRef.current = next
        clearSearch()
      }
      setSession(next)
      setStatus('')
      if (next) {
        window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
      }
    }).then(stop => {
      if (disposed) stop()
      else {
        unlisten = stop
        void invoke<DialogSession | null>('get_file_dialog_search_session').then(current => {
          if (!disposed && current) {
            sessionRef.current = current
            setSession(current)
          }
        })
      }
    })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [clearSearch])

  useEffect(() => {
    if (!sessionRef.current) return
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
  }, [session?.hwnd, session?.processId])

  const activate = async (item: SearchHit) => {
    const targetSession = sessionRef.current
    if (!targetSession) return
    const generation = sessionGenerationRef.current
    const targetDirectory = mapSearchResultToDialogDirectory(item.path, item.isFolder, item.parent)
    if (!targetDirectory) return
    try {
      const result = await invoke<string>('navigate_file_dialog_directory', {
        hwnd: targetSession.hwnd,
        processId: targetSession.processId,
        targetDirectory,
      })
      if (generation !== sessionGenerationRef.current || sessionRef.current !== targetSession)
        return
      if (result === 'copy-path') {
        await navigator.clipboard.writeText(targetDirectory)
        setStatus('无法验证导航结果，已复制目标文件夹路径。')
      } else if (result === 'navigated') {
        setStatus(
          targetSession.kind === 'save'
            ? '已验证目录切换。文件名和保存确认仍由你在原对话框中完成。'
            : '已验证文件对话框已切换到目标文件夹。'
        )
      } else {
        await navigator.clipboard.writeText(targetDirectory)
        setStatus('当前对话框不支持已验证的目录导航，已复制目标文件夹路径。')
      }
    } catch (error) {
      if (generation !== sessionGenerationRef.current || sessionRef.current !== targetSession)
        return
      try {
        await navigator.clipboard.writeText(targetDirectory)
        setStatus('无法操作当前对话框，已复制目标文件夹路径。')
      } catch {
        setStatus('无法操作当前对话框：' + String(error))
      }
    }
  }

  return (
    <main className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {session ? (
        <>
          <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3">
            <Search aria-hidden="true" className="size-4 text-muted-foreground" />
            <Input
              ref={inputRef}
              value={search.keyword}
              onChange={event => search.setKeyword(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  if (results.length > 0) {
                    search.setSelectedIndex(
                      (search.selectedIndex + 1 + results.length) % results.length
                    )
                  }
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  if (results.length > 0) {
                    search.setSelectedIndex(
                      (search.selectedIndex - 1 + results.length) % results.length
                    )
                  }
                }
                if (event.key === 'Enter') {
                  event.preventDefault()
                  if (!search.isKeywordCommitted || search.searchPending) {
                    search.submitSearch()
                    return
                  }
                  if (search.selectedIndex < 0 || search.selectedIndex >= results.length) return
                  const item = results[search.selectedIndex]
                  if (item) void activate(item)
                }
              }}
              aria-label="搜索文件、文件夹和应用"
              placeholder="搜索文件、文件夹和应用"
              className="h-8 min-w-0 flex-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
            />
            <span className="text-xs text-muted-foreground">
              {session.kind === 'save'
                ? '另存为'
                : session.kind === 'folder'
                  ? '选择文件夹'
                  : '打开'}
            </span>
          </header>
          <section className="min-h-0 flex-1 overflow-y-auto p-2" aria-label="搜索结果">
            {search.error ? (
              <div role="alert" className="flex items-center gap-2 p-3 text-sm text-destructive">
                <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
                <span>{search.error}</span>
              </div>
            ) : results.length > 0 ? (
              <div className="relative" style={{ height: `${count * 44}px` }}>
                {results.map((item, index) => (
                  <SearchResultRow
                    key={item.path}
                    index={index}
                    item={item}
                    top={index * 44}
                    height={44}
                    iconBase64={item.iconBase64 || resolveSearchIcon(item.path, item.isFolder)}
                    selected={search.selectedIndex === index}
                    openOnDoubleClick={false}
                    onSelect={search.setSelectedIndex}
                    onHover={search.setSelectedIndex}
                    onActivate={value => void activate(value)}
                  />
                ))}
              </div>
            ) : search.searchPending ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">正在搜索...</p>
            ) : search.keyword.trim() ? (
              <p className="px-3 py-4 text-sm text-muted-foreground">没有匹配结果</p>
            ) : (
              <p className="px-3 py-4 text-sm text-muted-foreground">输入名称以搜索</p>
            )}
          </section>
          <footer className="flex min-h-12 shrink-0 items-center border-t border-border px-3 py-2">
            <p
              role="status"
              aria-live="polite"
              className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            >
              {status || '选择结果尝试切换对话框目录'}
            </p>
          </footer>
        </>
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
          等待标准文件对话框
        </div>
      )}
    </main>
  )
}
