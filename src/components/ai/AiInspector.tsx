import { useEffect, useMemo, useRef, useState } from 'react'
import { Brain, CircleGauge, X } from 'lucide-react'
import { translate } from '@/lib/i18n'
import type { AiOrganizeSession } from '../../lib/aiOrganizeSessions'
import type { AiConfig } from '../../lib/aiConfigStore'
import { resolveModelProfile } from '../../lib/aiModelProfile'
import { Button } from '../ui/button'
import { agentMemory, type AgentMemory } from './agentMemory'
import {
  AUTO_COMPACT_RATIO,
  contextReadout,
  conversationTurns,
  estimateText,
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
    if (
      action === 'clear' &&
      !window.confirm(translate('清空所有偏好规则和整理记忆？不会删除聊天记录。'))
    )
      return
    setSaving(true)
    setError('')
    try {
      const data = await agentMemory(action, value)
      setMemory(data)
      if (action !== 'forget') setRules(data.rules.join('\n'))
    } catch (e) {
      setError(String(e))
    } finally {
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

function UsageDetails({
  usage,
  session,
}: {
  usage?: AgentUsage
  session: AiOrganizeSession | null
}) {
  const { latest, totalTokens } = sessionUsage(session, usage)
  const rate = latest?.inputTokens
    ? `${((latest.cachedTokens / latest.inputTokens) * 100).toFixed(1)}%`
    : '—'
  const rows = [
    [translate('模型'), latest?.model],
    [translate('会话对话轮数'), conversationTurns(session).length],
    [translate('本次任务模型请求次数'), latest?.requests],
    [translate('输入（含缓存）'), latest?.inputTokens],
    [translate('输出'), latest?.outputTokens],
    [translate('缓存读取'), latest?.cachedTokens],
    [translate('缓存写入'), latest?.cacheWriteTokens],
    [translate('缓存命中率'), rate],
    [translate('本次任务压缩次数'), latest?.compactions],
    [translate('本次任务 Token'), latest?.totalTokens],
    [translate('会话累计 Token'), totalTokens],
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
        {translate('用量来自服务商，未上报的用量不计入合计。')}
      </p>
    </div>
  )
}

export function AiInspector(
  props: InspectorProps & { config: AiConfig | null; busy: boolean; input: string }
) {
  const { session, usage, config, inspector, setInspector, busy, input, onLocalCommand } = props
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
  const profile = config ? resolveModelProfile(config) : undefined
  const context = useMemo(
    () => contextReadout(session, config?.model, profile?.contextWindow ?? 8192, usage),
    [session, config?.model, profile?.contextWindow, usage]
  )
  const { limit, source, estimated } = context
  const next = context.next + (input.trim() ? estimateText(input.trim()) + 8 : 0)
  const used = source === 'next' ? next : context.used
  const ratio = (used / limit) * 100
  const percent = ratio > 0 && ratio < 0.1 ? '<0.1' : Number(ratio.toFixed(1)).toString()
  const label = translate(
    source === 'live' ? '当前请求上下文' : source === 'last' ? '最近请求上下文' : '下一轮预计输入'
  )
  const close = () => {
    setInspector(null)
    trigger.current?.focus()
  }
  return (
    <>
      <button
        type="button"
        ref={trigger}
        title={`${label} · ${used.toLocaleString()} / ${limit.toLocaleString()} Token`}
        aria-label={`${translate('上下文与用量')} · ${label} ${percent}%`}
        aria-haspopup="dialog"
        onClick={() => setInspector('usage')}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] tabular-nums text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CircleGauge className="size-3.5" />
        <span>{percent}%</span>
      </button>
      {inspector && (
        <dialog
          ref={dialog}
          aria-label={translate(inspector === 'memory' ? '整理记忆' : '上下文与用量')}
          onCancel={close}
          className="m-auto max-h-[85vh] w-[min(420px,92vw)] overflow-y-auto rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl backdrop:bg-black/30"
        >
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
            <MemoryEditor busy={busy} />
          ) : (
            <div className="space-y-4">
              <div>
                <div className="flex justify-between text-xs">
                  <span>
                    {label}
                    {estimated && source !== 'next' ? translate('（估算）') : ''}
                  </span>
                  <span className="tabular-nums">
                    {used.toLocaleString()} / {limit.toLocaleString()} · {percent}%
                  </span>
                </div>
                <progress className="mt-2 h-1.5 w-full accent-primary" max={limit} value={used} />
                {source === 'last' && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {translate(
                      '最近请求含工具结果和回复。下一轮预计输入 {tokens} Token，不重复发送临时工具结果。',
                      { tokens: next.toLocaleString() }
                    )}
                  </p>
                )}
                <p className="mt-1 text-xs text-muted-foreground">
                  {translate('预计占用达到 {percent}% 时自动压缩上下文。', {
                    percent: AUTO_COMPACT_RATIO * 100,
                  })}
                </p>
              </div>
              <UsageDetails session={session} usage={usage} />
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
                /usage · /compact · /memory · /retry · /clear
              </p>
            </div>
          )}
        </dialog>
      )}
    </>
  )
}
