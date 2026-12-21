import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { RefreshCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'
import { useI18n } from '@/lib/i18n'
import { describeOperation, type Operation } from './operationLog'

export function OperationLogPanel() {
  const { t, locale } = useI18n()
  const toast = useToast()
  const [entries, setEntries] = useState<Operation[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [clearing, setClearing] = useState(false)
  const request = useRef(0)
  const time = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }),
    [locale]
  )

  const reload = useCallback(async () => {
    const id = ++request.current
    try {
      const next = await invoke<Operation[]>('list_operation_log')
      if (request.current !== id) return
      setEntries(next)
      setFailed(false)
    } catch {
      if (request.current !== id) return
      setEntries(null)
      setFailed(true)
    }
  }, [])

  useEffect(() => {
    let active = true
    const refresh = () => {
      if (active) void reload()
    }
    const subscription = getCurrentWindow().listen('desktopgo:operation-log-changed', refresh)
    void subscription.then(refresh, refresh)
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
      void subscription.then(
        unlisten => unlisten(),
        () => {}
      )
    }
  }, [reload])

  const clear = async () => {
    if (
      clearing ||
      !window.confirm(t('确定清空本机的所有操作日志吗？清空后无法恢复，文件和图标不受影响。'))
    )
      return
    setClearing(true)
    try {
      await invoke('clear_operation_log')
      await reload()
    } catch {
      toast.error(t('清空操作日志失败，请重试。'))
    } finally {
      setClearing(false)
    }
  }

  return (
    <section data-setting-id="operation-log" aria-labelledby="operation-log-heading">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3">
        <div>
          <h2 id="operation-log-heading" className="text-base font-semibold">
            {t('操作日志')}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t('仅在本机保留最近 500 条文件和图标操作，按本地时间显示。')}
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={clearing} onClick={reload}>
            <RefreshCw />
            {t('刷新日志')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="text-destructive"
            disabled={clearing || (!failed && !entries?.length)}
            onClick={clear}
          >
            <Trash2 />
            {t('清空日志')}
          </Button>
        </div>
      </div>
      <div className="overflow-hidden rounded-card border border-border/80 bg-card">
        {failed ? (
          <p role="alert" className="p-4 text-sm text-destructive">
            {t('读取操作日志失败，请刷新重试。')}
          </p>
        ) : !entries?.length ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            {entries
              ? t('暂无操作记录。启用后通过 DesktopGo 进行的文件和图标操作会显示在这里。')
              : t('加载中...')}
          </p>
        ) : (
          <ol className="divide-y divide-border/70">
            {entries.map((entry, index) => {
              const { label, result, warning } = describeOperation(entry, t)
              const path = entry.private ? null : entry.path
              return (
                <li key={index} className="space-y-1 px-4 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <span className="text-sm font-medium [overflow-wrap:anywhere]">
                      {label} ·{' '}
                      {entry.private ? t('隐藏的项目') : path?.split('\\').pop() || t('图标条目')}
                    </span>
                    <time className="text-xs tabular-nums text-muted-foreground">
                      {time.format(entry.at)}
                    </time>
                  </div>
                  {path && (
                    <p className="select-text text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {entry.previous && <>{entry.previous} → </>}
                      {path}
                    </p>
                  )}
                  <p className={warning ? 'text-xs text-destructive' : 'text-xs'}>{result}</p>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </section>
  )
}
