import { useEffect, useRef, useState } from 'react'
import { getCurrentLanguage } from '../../../lib/i18n/language'
import { managerData } from './inventory'
import { Button } from '../../ui/button'
import { useToast } from '../../ui/toast'
import { UsageInitializationError } from '../../settings/aiUsage/ready'
import { automationMessages } from './messages'
import { active, defaults, empty, valid, type Entry, type Options, type Report } from './schedule'
import {
  authorize,
  cancel,
  clear,
  dryRun,
  observe,
  pause,
  poll,
  read,
  resume,
  revoke,
  undoEntry,
} from './controller'
import type { Advice } from './advice'

/** Mount once in the persistent launchpad. The callback should invalidate its live layout. */
export function AutomationHost({
  onLayoutChanged,
  busy = false,
}: {
  onLayoutChanged: () => void
  busy?: boolean
}) {
  const notify = useRef(onLayoutChanged)
  useEffect(() => {
    notify.current = onLayoutChanged
  }, [onLayoutChanged])
  const [notice, setNotice] = useState<Entry | 'error'>()
  const t = automationMessages[getCurrentLanguage()]
  useEffect(() => {
    let worker: AbortController | undefined
    let closed = false
    async function check() {
      if (
        closed ||
        busy ||
        worker ||
        document.querySelector('[data-icon-dragging="true"], [data-folder-modal="true"]')
      )
        return
      worker = new AbortController()
      try {
        const entry = await poll(worker.signal)
        if (
          !closed &&
          entry &&
          (entry.invalid.length ||
            entry.unknown.length ||
            entry.moves.some(m => m.suggested) ||
            ['failed', 'conflict', 'manual'].includes(entry.outcome))
        )
          setNotice(entry)
      } catch {
        if (!closed) setNotice('error')
      } finally {
        worker = undefined
      }
    }
    const abort = () => worker?.abort()
    const off = observe(kind => {
      if (kind === 'stop') {
        abort()
        setNotice(undefined)
      }
      if (kind === 'refresh') notify.current()
      if (kind === 'state' && !worker) void check()
    })
    const timer = setInterval(check, 30_000)
    window.addEventListener('pagehide', abort)
    void check()
    return () => {
      closed = true
      abort()
      off()
      clearInterval(timer)
      window.removeEventListener('pagehide', abort)
    }
  }, [busy])
  if (!notice) return null
  return (
    <aside
      role="status"
      className="fixed bottom-6 right-6 z-50 max-w-sm rounded-xl border border-border bg-background p-4 text-sm text-foreground shadow-lg"
    >
      <strong>{t.title}</strong> · {notice === 'error' ? t.error : t[notice.outcome]}
      {notice !== 'error' && (
        <p>
          {t.invalid}: {notice.invalid.length} · {t.suggested}:{' '}
          {notice.moves.filter(m => m.suggested).length + notice.unknown.length}
        </p>
      )}
      <p>{t.notice}</p>
      <Button size="sm" onClick={() => setNotice(undefined)}>
        {t.dismiss}
      </Button>
    </aside>
  )
}
const flags = ['group', 'suggest', 'remind', 'sort', 'model', 'web'] as const
const time = (n: number) => new Date(n).toLocaleString()

/** Mount in the trusted AI window. No background model or web service is enabled here. */
export function AutomationManager({ busy = false }: { busy?: boolean }) {
  const en = getCurrentLanguage() === 'en',
    t = automationMessages[en ? 'en' : 'zh']
  const toast = useToast()
  const [state, setState] = useState(empty)
  const [options, setOptions] = useState<Options>(defaults)
  const [names, setNames] = useState(new Map<string, string>())
  const [groups, setGroups] = useState<string[]>([])
  const [preview, setPreview] = useState<Report>()
  const [advice, setAdvice] = useState<{ id: string; result: Advice }>()
  const [error, setError] = useState(false)
  const [running, setRunning] = useState(false)
  const [now, setNow] = useState(Date.now)
  const [tasks] = useState(() => new Set<AbortController>())
  useEffect(() => {
    let closed = false,
      version = 0
    let listing: AbortController | undefined
    async function load(initial = false) {
      listing?.abort()
      const controller = new AbortController()
      listing = controller
      const seq = ++version
      try {
        const next = read()
        setState(next)
        setNow(Date.now())
        if (initial && next.grant) setOptions(next.grant)
        const data = await managerData(next, controller.signal, () => {
          const grant = read().grant
          return active(grant, Date.now()) && grant.token === next.grant?.token
        })
        if (closed || seq !== version) return
        setGroups(data.groups.map(g => g.id))
        setNames(data.names)
      } catch {
        if (!closed && !controller.signal.aborted) setError(true)
      }
    }
    const abort = () => {
      listing?.abort()
      tasks.forEach(task => task.abort())
    }
    const off = observe(kind => {
      if (kind === 'stop') {
        abort()
        setAdvice(undefined)
      }
      void load()
    })
    const timer = setInterval(() => setNow(Date.now()), 5000)
    window.addEventListener('pagehide', abort)
    void load(true)
    return () => {
      closed = true
      off()
      abort()
      clearInterval(timer)
      window.removeEventListener('pagehide', abort)
    }
  }, [tasks])
  useEffect(() => {
    if (busy) tasks.forEach(task => task.abort())
  }, [busy, tasks])
  const g = state.grant
  const enabled = active(g, now)
  const disabled = busy || running
  function perform(fn: (signal: AbortSignal) => Promise<void>) {
    if (tasks.size || busy) return
    const c = new AbortController()
    tasks.add(c)
    setRunning(true)
    setError(false)
    setAdvice(undefined)
    void fn(c.signal)
      .catch(error => {
        if (c.signal.aborted) return
        if (error instanceof UsageInitializationError) toast.error(error.message)
        else setError(true)
      })
      .finally(() => {
        tasks.delete(c)
        setRunning(false)
      })
  }
  const change = (patch: Partial<Options>) => {
    setOptions({ ...options, ...patch })
    setPreview(undefined)
  }
  const name = (id: string) => names.get(id) ?? id
  const details = (report: Report, entry?: Entry) => (
    <div className="space-y-1 break-words text-xs">
      {report.moves.map(m => (
        <p key={m.id}>
          {m.suggested ? t.suggested : t.move}: {name(m.id)} · {name(m.from)} → {name(m.to)}
        </p>
      ))}
      {report.sorted.length > 0 && (
        <p>
          {t.sorted}: {report.sorted.map(name).join(', ')}
        </p>
      )}
      {report.orders.map(order => (
        <p key={order.id}>
          {name(order.id)}: {order.before.map(name).join(', ')} → {order.after.map(name).join(', ')}
        </p>
      ))}
      {report.invalid.length > 0 && (
        <p>
          {t.invalid}: {report.invalid.map(name).join(', ')}
        </p>
      )}
      {report.unknown.map(id => (
        <div key={id}>
          {t.unknown}: {name(id)}
          {enabled &&
            entry?.token === g.token &&
            (['model', 'web'] as const).map(
              kind =>
                g[kind] && (
                  <Button
                    key={kind}
                    size="sm"
                    variant="outline"
                    disabled={disabled}
                    onClick={() =>
                      perform(async signal => {
                        const { advise } = await import('./advice')
                        const result = await advise(
                          id,
                          kind,
                          signal,
                          (receiver, query) => window.confirm(`${t.review}\n${receiver}\n${query}`),
                          en,
                          toast
                        )
                        if (!signal.aborted) setAdvice({ id, result })
                      })
                    }
                  >
                    {t[kind]}
                  </Button>
                )
            )}
          {enabled && entry?.token === g.token && advice?.id === id && (
            <div>
              {advice.result.group ?? t.empty}
              {advice.result.sources?.map(s => (
                <p key={s.url}>
                  {s.title} · {s.url}
                </p>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
  return (
    <section className="space-y-3 text-sm" aria-label={t.title}>
      <strong>
        {t.title} · {!g ? t.off : g.expires <= now ? t.expired : g.paused ? t.paused : t.active}
      </strong>
      <p className="text-xs text-muted-foreground">{t.info}</p>
      {g && (
        <div className="space-y-1 rounded-lg border border-border p-2">
          <p>
            {flags
              .filter(f => g[f])
              .map(f => t[f])
              .join(' · ')}
          </p>
          <p>
            {t.scope}: {g.groups.map(name).join(', ')}
          </p>
          <p>
            {t.until} {time(g.expires)} {(g.remind || g.sort) && ` · ${t.next} ${time(state.due)}`}
          </p>
          <div className="flex flex-wrap gap-1">
            {enabled && (
              <Button size="sm" onClick={pause}>
                {t.pause}
              </Button>
            )}
            {g.paused && now < g.expires && (
              <Button size="sm" disabled={disabled} onClick={() => perform(resume)}>
                {t.resume}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void revoke()
                  .then(() => {
                    setOptions(defaults)
                    setPreview(undefined)
                  })
                  .catch(() => setError(true))
              }
            >
              {t.revoke}
            </Button>
          </div>
        </div>
      )}
      <fieldset disabled={disabled} className="space-y-2">
        {flags.map(f => (
          <label className="block" key={f}>
            <input
              type="checkbox"
              disabled={(f === 'model' || f === 'web') && !options.suggest}
              checked={options[f]}
              onChange={e =>
                change({
                  [f]: e.target.checked,
                  ...(f === 'suggest' && !e.target.checked ? { web: false, model: false } : {}),
                })
              }
            />{' '}
            {t[f]}
          </label>
        ))}
        <p className="text-xs text-muted-foreground">{t.privacy}</p>
        <fieldset className="flex flex-wrap gap-2">
          <legend>{t.scope}</legend>
          {groups.map(id => (
            <label key={id}>
              <input
                type="checkbox"
                checked={options.groups.includes(id)}
                onChange={e =>
                  change({
                    groups: e.target.checked
                      ? [...options.groups, id]
                      : options.groups.filter(key => key !== id),
                  })
                }
              />{' '}
              {name(id)}
            </label>
          ))}
        </fieldset>
        <label>
          {t.days}{' '}
          <input
            className="w-16 rounded border bg-transparent px-1"
            type="number"
            min={options.sort || options.remind ? 8 : 1}
            max={90}
            value={options.days}
            onChange={e => change({ days: Number(e.target.value) })}
          />
        </label>
        <p className="text-xs text-muted-foreground">{t.simulation}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!valid(options)}
            onClick={() =>
              perform(async signal => {
                const result = await dryRun(options, signal)
                if (result.blocked) throw Error('protected')
                if (signal.aborted) return
                setNames(previous => new Map([...previous, ...result.names]))
                setPreview(result.report)
              })
            }
          >
            {t.dry}
          </Button>
          <Button
            size="sm"
            disabled={!valid(options)}
            onClick={() => perform(signal => authorize(options, signal))}
          >
            {t.enable}
          </Button>
        </div>
      </fieldset>
      {(running || enabled) && (
        <Button size="sm" variant="outline" onClick={cancel}>
          {t.stop}
        </Button>
      )}
      {error && <p role="alert">{t.error}</p>}
      {preview && (
        <article className="rounded-lg border border-border p-2">
          {t.simulation}
          {details(preview)}
        </article>
      )}
      <div className="flex items-center justify-between">
        <strong>{t.history}</strong>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => {
            perform(signal => clear(state, signal, () => window.confirm(t.discard)))
          }}
        >
          {t.clear}
        </Button>
      </div>
      {state.history.map(e => (
        <article
          className="space-y-1 rounded-lg border border-border p-2"
          key={`${e.token}:${e.at}`}
        >
          <p>
            {time(e.at)} · {e.weekly && `${t.weekly} · `}
            {t.added}: {e.newCount} · {t[e.outcome]}
          </p>
          <p className="text-xs text-muted-foreground">
            {t.scope}: {e.scope.map(name).join(', ')} · {time(e.issued)} — {time(e.expires)}
          </p>
          {details(e, e)}
          {e.outcome === 'applied' && e.ref && (
            <Button
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() =>
                perform(signal =>
                  undoEntry(e, signal, text => window.confirm(`${t.confirmUndo}\n${text}`))
                )
              }
            >
              {t.undo}
            </Button>
          )}
        </article>
      ))}
    </section>
  )
}
