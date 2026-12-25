import { useEffect, useRef, useState } from 'react'
import { Brain, CircleGauge, X } from 'lucide-react'
import { translate } from '@/lib/i18n'
import type { AiOrganizeSession } from '../../lib/aiOrganizeSessions'
import type { AiConfig } from '../../lib/aiConfigStore'
import { resolveModelProfile } from '../../lib/aiModelProfile'
import { Button } from '../ui/button'
import { confirmUnchanged } from './conversation/confirm'
import { agentMemory, type AgentMemory } from './agentMemory'
import {
  AUTO_COMPACT_RATIO,
  contextReadout,
  conversationTurns,
  sessionUsage,
  type AgentUsage,
} from './agentContext'

export interface InspectorProps {
  inspector: 'usage' | 'memory' | null
  setInspector: (mode: 'usage' | 'memory' | null) => void
  session: AiOrganizeSession | null
  usage?: AgentUsage
  onLocalCommand: (value: string) => boolean
}

function MemoryEditor({ busy }: { busy: boolean }) {
  const [memory, setMemory] = useState<AgentMemory>()
  const [rules, setRules] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const version = useRef(0)
  const writing = useRef(false)
  useEffect(
    () => () => {
      version.current++
    },
    [busy, memory, rules]
  )
  useEffect(() => {
    let disposed = false
    void agentMemory()
      .then(data => {
        if (disposed) return
        setMemory(data)
        setRules(data.rules.join('\n'))
      })
      .catch(e => {
        if (!disposed) setError(String(e))
      })
    return () => {
      disposed = true
    }
  }, [])
  const save = async (action: 'rules' | 'forget' | 'clear', value = '') => {
    if (busy || writing.current || !memory) return
    writing.current = true
    const expected = version.current
    const current = () => version.current === expected
    setSaving(true)
    setError('')
    try {
      if (
        action === 'clear' &&
        (!(await confirmUnchanged(
          translate('清空旧整理规则、记录和撤销凭据？不会删除聊天或结构化保护。'),
          memory,
          () => agentMemory(),
          current
        )) ||
          !current())
      )
        return
      const data = await agentMemory(action, value)
      setMemory(data)
      if (action !== 'forget') setRules(data.rules.join('\n'))
    } catch (e) {
      setError(String(e))
    } finally {
      writing.current = false
      setSaving(false)
    }
  }
  const disabled = busy || saving || !memory
  return (
    <div className="space-y-3">
      <label className="block text-sm font-medium">
        {translate('长期整理规则')}
        <textarea
          value={rules}
          disabled={disabled}
          onChange={e => setRules(e.target.value)}
          rows={4}
          className="mt-2 block w-full rounded-lg border border-border bg-background p-2 text-sm font-normal"
          placeholder={translate('每行一条，例如：不要移动 Dock 中的图标。')}
        />
      </label>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{translate('最多 20 条，每条 200 字。')}</span>
        <Button
          size="sm"
          disabled={disabled || rules === memory?.rules.join('\n')}
          onClick={() => void save('rules', rules)}
        >
          {translate('保存规则')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <p className="border-t border-border pt-3 text-xs text-muted-foreground">
        {translate('仅参考最近 3 次已应用的分组。删除聊天不会清除这些偏好。')}
      </p>
      {memory?.runs.map(item => (
        <div key={item.id} className="flex items-start gap-2 text-xs">
          <div className="min-w-0 flex-1">
            <span className="text-muted-foreground">
              {new Date(item.at * 1000).toLocaleString()} ·{' '}
              {translate(item.applied ? '已应用' : '草稿')}
            </span>
            <p className="mt-1 break-words">
              {item.folders.join(' · ') || translate('图标位置调整')}
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => void save('forget', item.id)}
          >
            {translate('删除')}
          </Button>
        </div>
      ))}
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => void save('clear')}>
        {translate('清空记忆')}
      </Button>
    </div>
  )
}

function compactTokens(value: number) {
  return value < 1000 ? String(value) : Number((value / 1000).toFixed(1)) + 'k'
}

function contextDisplay(context: ReturnType<typeof contextReadout>) {
  const { used, limit } = context
  const label = translate('上下文')
  const count = used?.toLocaleString() ?? '—'
  if (!limit) {
    const tokens = used === undefined ? '—' : count + ' Token'
    return { ...context, label, tokens, badge: tokens }
  }
  const tokens = count + ' / ' + limit.toLocaleString() + ' Token'
  if (used === undefined) return { ...context, label, tokens, badge: '—' }
  const ratio = (used / limit) * 100
  const badge = ratio < 0.1 ? '<0.1%' : Number(ratio.toFixed(ratio < 10 ? 1 : 0)) + '%'
  return { ...context, label, tokens, badge }
}

function SessionContext({
  display,
  model,
}: {
  display: ReturnType<typeof contextDisplay>
  model: string | undefined
}) {
  const { used, limit } = display
  const measured = used !== undefined && limit !== undefined
  return (
    <div className="text-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <span className="font-medium">{display.label}</span>
        <span className="tabular-nums text-muted-foreground" title={display.tokens}>
          {measured
            ? compactTokens(used) + '/' + compactTokens(limit) + ' (' + display.badge + ')'
            : display.tokens}
        </span>
      </div>
      {measured ? (
        <progress
          className="mt-2 block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-foreground"
          aria-label={display.label}
          aria-valuetext={display.tokens}
          max={limit}
          value={used}
        />
      ) : (
        <>
          <div aria-hidden="true" className="mt-2 h-1.5 rounded-full bg-muted" />
          <p className="mt-1 leading-5 text-muted-foreground">
            {used === undefined && translate('等待当前模型上报完整用量。')}{' '}
            {!limit && translate('模型上下文窗口上限未知。')}
          </p>
        </>
      )}
      <div className="mt-2 flex justify-between gap-3 text-muted-foreground">
        <span className="shrink-0">{translate('模型')}</span>
        <span className="break-all text-right">{model || '—'}</span>
      </div>
    </div>
  )
}

function UsageDetails({
  usage,
  session,
}: {
  usage?: AgentUsage
  session: AiOrganizeSession | null
}) {
  const totals = sessionUsage(session, usage)
  const rate = totals.inputTokens
    ? `${((totals.cachedTokens / totals.inputTokens) * 100).toFixed(1)}%`
    : '—'
  const rows = [
    [translate('会话累计 Token'), totals.totalTokens],
    [translate('会话对话轮数'), conversationTurns(session).length],
    [translate('会话模型请求次数'), totals.requests],
    [translate('输入（含缓存）'), totals.inputTokens],
    [translate('输出'), totals.outputTokens],
    [translate('缓存读取'), totals.cachedTokens],
    [translate('缓存写入'), totals.cacheWriteTokens],
    [translate('缓存命中率'), rate],
    [translate('会话自动压缩次数'), totals.compactions],
  ] as const
  return (
    <div className="space-y-3 text-sm">
      <dl className="space-y-1.5">
        {rows.map(([label, value]) => (
          <div className="flex items-start justify-between gap-4" key={label}>
            <dt className="shrink-0 text-muted-foreground">{label}</dt>
            <dd className="break-all text-right font-medium tabular-nums">
              {value?.toLocaleString() ?? '—'}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs leading-5 text-muted-foreground">
        {translate('每条开始执行的消息算一轮。读取工具结果后，模型可能在同一轮内继续请求。')}{' '}
        {translate('用量来自服务商，未上报的用量不计入合计。')}{' '}
        {totals.legacyTokens > 0 &&
          translate('早期归档仅保存了 Token 总量，分项统计仅含有明细的记录。')}
      </p>
    </div>
  )
}

export function AiInspector(
  props: InspectorProps & {
    config: AiConfig | null
    busy: boolean
    structuredRules?: import('react').ReactNode
  }
) {
  const { session, usage, config, inspector, setInspector, busy, onLocalCommand } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const node = dialog.current
    if (!node || !inspector) return
    if (!node.open) node.showModal()
    return () => {
      node.close()
    }
  }, [inspector])
  const model = usage?.model ?? config?.model.trim()
  const profile = config && model ? resolveModelProfile({ ...config, model }) : undefined
  const limit = profile?.source === 'estimate' ? undefined : profile?.contextWindow
  const display = contextDisplay(contextReadout(session, model, limit, usage))
  const close = () => {
    setInspector(null)
    trigger.current?.focus()
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        title={display.label + ' · ' + display.tokens}
        aria-label={translate('上下文与用量') + ' · ' + display.label + ' ' + display.badge}
        aria-haspopup="dialog"
        onClick={() => setInspector('usage')}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] tabular-nums text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CircleGauge className="size-3.5" />
        <span>{display.badge}</span>
      </button>
      {inspector && (
        <dialog
          ref={dialog}
          aria-label={translate(inspector === 'memory' ? '整理记忆' : '上下文与用量')}
          onCancel={close}
          className="window-portal-overlay overflow-hidden bg-black/30 text-popover-foreground open:flex"
        >
          <div className="m-auto max-h-[85vh] w-[min(420px,92vw)] max-w-full overflow-y-auto rounded-xl border border-border bg-popover p-4 shadow-xl">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">
                {translate(inspector === 'memory' ? '整理记忆' : '上下文与用量')}
              </h2>
              <button
                type="button"
                aria-label={translate('关闭')}
                className="rounded p-1 hover:bg-accent"
                onClick={close}
              >
                <X className="size-4" />
              </button>
            </div>
            {inspector === 'memory' ? (
              <div className="space-y-4">
                {props.structuredRules}
                <MemoryEditor key={session?.id} busy={busy} />
              </div>
            ) : (
              <div className="space-y-4">
                <SessionContext display={display} model={model} />
                <UsageDetails session={session} usage={usage} />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!session}
                  onClick={() => {
                    if (onLocalCommand('/usage settings')) close()
                  }}
                >
                  {translate('查看本会话用量')}
                </Button>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    size="sm"
                    onClick={() => {
                      onLocalCommand('/compact')
                      close()
                    }}
                  >
                    {translate('压缩上下文')}
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setInspector('memory')}>
                    <Brain className="size-4" />
                    {translate('整理记忆')}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {translate('单次请求预计占用达到窗口的 {percent}% 时自动压缩。', {
                    percent: AUTO_COMPACT_RATIO * 100,
                  })}
                </p>
                <p className="text-xs text-muted-foreground">
                  /usage · /compact · /memory · /retry · /clear
                </p>
              </div>
            )}
          </div>
        </dialog>
      )}
    </>
  )
}
