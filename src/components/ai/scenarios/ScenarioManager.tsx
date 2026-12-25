import { useEffect, useState, useRef } from 'react'
import { getCurrentLanguage } from '../../../lib/i18n/language'
import { Button } from '../../ui/button'
import { preferenceTopics, type PreferenceTopic } from '../agentMemory'
import type {
  ChangePlan,
  ConfirmationScope,
  ExecutionRequest,
  OperationContext,
  PlanRef,
} from '../contracts/index'
import { checkScope } from '../contracts/index'
import { preferenceMessages } from '../preferences/messages'
import { searchMessages } from '../product/search/messages'
import { preferenceKeys } from '../product/search/options'
import { describeSetting } from '../settings/catalog'
import {
  compareScenarios,
  layoutComparison,
  scenarioKeys,
  scenarioMessages,
  type Rules,
  type ScenarioPreview,
  type ScenarioService,
  type ScenarioState,
} from './index'

type Props = {
  service: ScenarioService
  context: OperationContext
  approve: (
    plan: ChangePlan,
    direction: 'submit' | 'undo',
    signal: AbortSignal
  ) => Promise<{ request: ExecutionRequest; scopes: readonly ConfirmationScope[] } | null>
  showLayout?: (plan: PlanRef) => void
  proposal?: { name: string; copy?: string }
  initialPreview?: ScenarioPreview
  reviewRequest?:PlanRef
  captureDisabled?:boolean
  onChanged?: () => void
}
const toggle = <T,>(values: T[], key: T) =>
  values.includes(key) ? values.filter(v => v !== key) : [...values, key]
const field = 'rounded-lg border border-border bg-background px-3 py-2 text-sm'
export function ScenarioManager(props: Props) {
  return (
    <Manager
      key={JSON.stringify([props.context, props.proposal, props.initialPreview?.plan?.planId])}
      {...props}
    />
  )
}
function Manager({
  service,
  context,
  approve,
  showLayout,
  proposal,
  initialPreview,
  reviewRequest,
  captureDisabled,
  onChanged,
}: Props) {
  const lang = getCurrentLanguage(),
    t = scenarioMessages[lang],
    p = preferenceMessages[lang],
    s = searchMessages[lang]
  const lifecycle = useRef(new AbortController())
  const [state, setState] = useState<ScenarioState>()
  const [name, setName] = useState(proposal?.name ?? '')
  const [id, setId] = useState(proposal?.copy ?? ''),
    [other, setOther] = useState('')
  const [layout, setLayout] = useState(false),
    [settings, setSettings] = useState<(typeof scenarioKeys)[number][]>([]),
    [search, setSearch] = useState<(typeof preferenceKeys)[number][]>([]),
    [rules, setRules] = useState<Rules>({})
  const [view, setView] = useState<ScenarioPreview | undefined>(initialPreview),
    [undo, setUndo] = useState(false),
    [approved, setApproved] = useState<string[]>([])
  const [busy, setBusy] = useState(false),
    [status, setStatus] = useState(''),
    [history, setHistory] = useState<ChangePlan[]>([])
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let active = true
    void Promise.all([service.read(), service.history()])
      .then(([data, result]) => {
        if (!active) return
        setState(data)
        if (result.ok)
          setHistory(
            result.value
              .map(r => r.plan)
              .filter(
                plan =>
                  plan.context.source === 'scene' &&
                  plan.context.callerId === context.callerId &&
                  plan.state === 'applied' &&
                  !!plan.undoRef
              )
          )
      })
      .catch(() => {
        if (active) setStatus(t.failed)
      })
    return () => {
      active = false
    }
  }, [service, reload, t, context.callerId])
  const plan = view?.plan
  const reviewNotice=useRef<HTMLParagraphElement>(null)
  const returned=!!plan&&reviewRequest?.planId===plan.planId&&reviewRequest.revision===plan.revision
  useEffect(()=>{if(returned)reviewNotice.current?.focus()},[returned,reviewRequest])
  useEffect(
    () => () => {
      if (plan?.state === 'preview') void service.cancel(plan)
    },
    [plan, service]
  )
  useEffect(() => {
    const controller = new AbortController()
    lifecycle.current = controller
    return () => controller.abort()
  }, [service])
  const reset = () => {
    setView(undefined)
    setApproved([])
    setUndo(false)
    setStatus('')
  }
  const run = async (work: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setStatus('')
    try {
      await work()
    } catch {
      setStatus(t.failed)
    } finally {
      setBusy(false)
    }
  }
  const writable = context.mode !== 'suggest' && context.source === 'scene'
  const scenes =
      state?.scenarios.filter(
        scene =>
          (!context.locked || context.selectedIds.includes(scene.id)) &&
          checkScope(context.scope, 'scene.list', [scene.id]).ok
      ) ?? [],
    left = scenes.find(x => x.id === id),
    right = scenes.find(x => x.id === other)
  const save = (copy: boolean) =>
    run(async () => {
      if (!state||captureDisabled) return
      const result = await service.save(
        context,
        state.revision,
        name,
        copy ? id : { layout, settings, search, rules }
      )
      if (!result.ok) {
        setStatus(t[result.reason as keyof typeof t] ?? t.failed)
        return
      }
      setId(result.value.id)
      setName('')
      setReload(x => x + 1)
      setStatus(t.saved)
      onChanged?.()
    })
  const preview = () =>
    run(async () => {
      reset()
      const { signal } = lifecycle.current
      const result = await service.preview(context, id)
      if (!result.ok) {
        setStatus(t[result.reason as keyof typeof t] ?? t.failed)
        return
      }
      if (signal.aborted) {
        if (result.value.plan) await service.cancel(result.value.plan)
        return
      }
      setView(result.value)
    })
  const confirm = () =>
    run(async () => {
      if (!plan) return
      const direction = undo ? 'undo' : 'submit'
      const { signal } = lifecycle.current
      const ticket = await approve(structuredClone(plan), direction, signal)
      if (!ticket || signal.aborted) return
      const result = await service.confirm(plan, ticket.request, ticket.scopes, direction)
      const actual = result.ok ? result.value : (result.partial ?? null)
      setView({ plan: actual, blocked: !result.ok, notices: [] })
      setUndo(false)
      setApproved([])
      setStatus(
        result.ok ? (undo ? t.undone : t.applied) : (t[result.reason as keyof typeof t] ?? t.failed)
      )
      setReload(x => x + 1)
      if (result.ok) onChanged?.()
    })
  const label = (key: string) => {
    if (key === 'launchpadGridViewMode') return t.mode
    const setting = scenarioKeys.find(k => k === key)
    if (setting) return describeSetting(setting)[lang === 'zh' ? 'name' : 'englishName']
    if (preferenceKeys.some(k => k === key)) return s[key as keyof typeof s]
    if (Object.prototype.hasOwnProperty.call(t, key)) return t[key as keyof typeof t]
    return Object.prototype.hasOwnProperty.call(p, key) ? p[key as keyof typeof p] : key
  }
  const display = (v: unknown): string =>
    v === undefined
      ? '—'
      : v === null
        ? t.inherit
        : typeof v === 'boolean'
          ? v
            ? t.on
            : t.off
          : typeof v === 'object'
            ? String((v as { resourceId?: string }).resourceId ?? '—')
            : label(String(v))
  const options = scenes.map(x => (
    <option key={x.id} value={x.id}>
      {x.name}
    </option>
  ))
  const pending = !!plan && (undo || plan.state === 'preview') && !view?.blocked
  return (
    <section className="space-y-4 text-sm" aria-label={t.title}>
      <div className="flex items-center justify-between">
        <strong>{t.title}</strong>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            reset()
            setReload(x => x + 1)
          }}
        >
          {t.reload}
        </Button>
      </div>
      <p className="text-muted-foreground">{t.hint}</p>
      {state && Object.keys(state.rules).length > 0 && (
        <details>
          <summary>
            {p.active} · {t.rules}
          </summary>
          {Object.entries(state.rules).map(([key, value]) => (
            <p key={key}>
              {p[key as PreferenceTopic]}: {display(value)}
            </p>
          ))}
        </details>
      )}
      <fieldset className="space-y-3" disabled={busy || !state || pending}>
        <label className="flex flex-col gap-1">
          {t.current}
          <select
            className={field}
            value={id}
            onChange={e => {
              reset()
              setId(e.target.value)
            }}
          >
            <option value="">—</option>
            {options}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          {t.compare}
          <select className={field} value={other} onChange={e => setOther(e.target.value)}>
            <option value="">—</option>
            {options}
          </select>
        </label>
        {left && right && (
          <ul className="rounded-lg border p-3">
            {Object.entries(layoutComparison(left, right)).map(([k, v]) => (
              <li key={k}>
                {label(k)}: {display(v)}
              </li>
            ))}
            {compareScenarios(left, right).map(row => (
              <li key={row.group + row.key}>
                {label(row.key)}: {display(row.before)} → {display(row.after)}
              </li>
            ))}
          </ul>
        )}
        <Button size="sm" disabled={!left || !writable} onClick={preview}>
          {t.preview}
        </Button>
        <fieldset className="space-y-2" disabled={!writable}>
          <input
            className={field}
            aria-label={t.name}
            placeholder={t.name}
            maxLength={40}
            value={name}
            onChange={e => setName(e.target.value)}
          />
          <label className="block">
            <input type="checkbox" checked={layout} onChange={() => setLayout(!layout)} />{' '}
            {t.layout}
          </label>
          <details>
            <summary>{t.settings}</summary>
            {scenarioKeys.map(k => (
              <label className="block py-1" key={k}>
                <input
                  type="checkbox"
                  checked={settings.includes(k)}
                  onChange={() => setSettings(toggle(settings, k))}
                />{' '}
                {label(k)}
              </label>
            ))}
          </details>
          <details>
            <summary>{t.search}</summary>
            {preferenceKeys.map(k => (
              <label className="block py-1" key={k}>
                <input
                  type="checkbox"
                  checked={search.includes(k)}
                  onChange={() => setSearch(toggle(search, k))}
                />{' '}
                {s[k]}
              </label>
            ))}
          </details>
          <details>
            <summary>{t.rules}</summary>
            {preferenceTopics.map(k => (
              <label key={k} className="flex items-center justify-between py-1">
                {p[k]}
                <select
                  className={field}
                  value={rules[k] === null ? 'inherit' : (rules[k] ?? '')}
                  onChange={e => {
                    const next = { ...rules }
                    if (!e.target.value) delete next[k]
                    else
                      next[k] =
                        e.target.value === 'inherit'
                          ? null
                          : (e.target.value as Rules[PreferenceTopic])
                    setRules(next)
                  }}
                >
                  <option value="">{t.skip}</option>
                  <option value="inherit">{t.inherit}</option>
                  {(k === 'grouping'
                    ? (['sidebar', 'folders'] as const)
                    : (['prefer', 'avoid'] as const)
                  ).map(choice => (
                    <option key={choice} value={choice}>
                      {p[choice]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </details>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={
                !name.trim() ||
                captureDisabled||!(layout || settings.length || search.length || Object.keys(rules).length)
              }
              onClick={() => save(false)}
            >
              {t.save}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={captureDisabled||!left || !name.trim()}
              onClick={() => save(true)}
            >
              {t.copy}
            </Button>
          </div>
        </fieldset>
        {!!history.length && (
          <details>
            <summary>{t.history}</summary>
            {history.map(item => (
              <Button
                key={item.planId}
                variant="outline"
                size="sm"
                disabled={!writable}
                onClick={() => {
                  reset()
                  setUndo(true)
                  setView({ plan: item, notices: [], blocked: false })
                }}
              >
                {t.undo} · {item.planId.slice(0, 8)}
              </Button>
            ))}
          </details>
        )}
      </fieldset>
      {view && (
        <div className="space-y-2 rounded-xl border border-border p-3">
          {view.notices.map(({ code, key }, i) => (
            <p key={i}>
              {t[code]} · {label(key)}
            </p>
          ))}
          {returned&&pending&&<p tabIndex={-1} ref={reviewNotice} role="status">{lang==='zh'?'已退出启动台预览，尚未应用。请在此确认或取消。':'Launchpad preview closed. Nothing applied. Confirm or cancel here.'}</p>}
          {view.blocked ? t.blocked : !plan ? t.empty : pending ? t.review : null}
          {plan?.diffs.map(d => {
            const outcome = plan.outcomes.find(o => o.diffId === d.id)
            const before =
              d.kind === 'setting'
                ? { [d.key]: d.saved }
                : d.capabilityId === 'scene.layout'
                  ? {}
                  : JSON.parse(d.before)
            const after = d.kind === 'setting' ? { [d.key]: d.target } : JSON.parse(d.after)
            return (
              <div key={d.id} className="border-t py-2">
                <strong>
                  {d.risk} ·{' '}
                  {d.kind === 'setting'
                    ? label(d.key)
                    : d.capabilityId === 'scene.layout'
                      ? t.layout
                      : d.capabilityId === 'search.save'
                        ? t.search
                        : t.rules}
                </strong>
                {Object.keys(after).map(k => (
                  <p key={k}>
                    {label(k)}: {display(undo ? after[k] : before[k])} →{' '}
                    {display(undo ? before[k] : after[k])}
                  </p>
                ))}
                {d.kind === 'setting' && d.risk === 'L3' && pending && (
                  <label className="block">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={approved.includes(d.id)}
                      onChange={() => setApproved(toggle(approved, d.id))}
                    />{' '}
                    {describeSetting(d.key).purpose[lang]} · {t.approve}
                  </label>
                )}
                {outcome && <p>{t[outcome.state]}</p>}
              </div>
            )
          })}
          {pending && (
            <div className="flex flex-wrap gap-2">
              {showLayout &&
                !undo &&
                plan.diffs.some(d => d.kind === 'action' && d.capabilityId === 'scene.layout') && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => showLayout(plan)}
                  >
                    {t.show}
                  </Button>
                )}
              <Button
                size="sm"
                disabled={
                  busy ||
                  !writable ||
                  plan.diffs.some(d => d.risk === 'L3' && !approved.includes(d.id))
                }
                onClick={confirm}
              >
                {undo ? t.undo : t.confirm}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={reset}>
                {t.cancel}
              </Button>
            </div>
          )}
        </div>
      )}
      <p role="status">{status}</p>
    </section>
  )
}
