import { useEffect, useRef, useState } from 'react'
import { usagePort, type UsageRange } from '../../../lib/aiUsage'
import { action, card, control, type Label, type Text } from './messages'

import { reminderMessage, rangeLabel } from './format'
import { usageAccess } from './ready'

export function Budget({ t }: { t: Text }) {
  const [tokens, setTokens] = useState('')
  const [cost, setCost] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [state, setState] = useState<'loading' | 'error' | 'ready' | 'saving'>('loading')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (state !== 'loading') return
    let live = true
    void usagePort.getBudget().then(result => {
      if (!live) return
      if (!result.ok) return setState('error')
      setTokens(String(result.value.tokens ?? ''))
      setCost(String(result.value.cost?.amount ?? ''))
      setCurrency(result.value.cost?.currency ?? 'USD')
      setState('ready')
    })
    return () => {
      live = false
    }
  }, [state])
  async function save() {
    if (state !== 'ready') return
    setState('saving')
    const result = await usagePort.setBudget({
      tokens: tokens ? Number(tokens) : undefined,
      cost: cost ? { amount: Number(cost), currency } : undefined,
    })
    if (result.ok) {
      const alerts = await usagePort.takeReminders()
      setNotice(
        [t('已保存'), ...(alerts.ok ? alerts.value.map(a => reminderMessage(a, t)) : [])].join(
          ' · '
        )
      )
    } else setNotice(t('操作失败，请刷新后重试。'))
    setState('ready')
  }
  return (
    <section className={card}>
      <h3 className="font-semibold">{t('月度提醒')}</h3>
      <p>{t('仅通知，不停止任务。留空关闭；费用仅统计所选币种已定价的部分。')}</p>
      {state === 'error' ? (
        <button type="button" className={action} onClick={() => setState('loading')}>
          {t('加载失败，请重试。')}
        </button>
      ) : (
        <form
          onChange={() => setNotice('')}
          onSubmit={event => {
            event.preventDefault()
            void save()
          }}
        >
          <fieldset disabled={state !== 'ready'} className="flex flex-wrap gap-2 items-end">
            <label>
              Token
              <input
                className={`${control} block w-32`}
                type="number"
                min={1}
                value={tokens}
                onChange={e => setTokens(e.target.value)}
              />
            </label>
            <label>
              {t('费用')}
              <input
                className={`${control} block w-28`}
                type="number"
                step="any"
                min={0}
                value={cost}
                onChange={e => setCost(e.target.value)}
              />
            </label>
            <label>
              {t('币种')}
              <input
                className={`${control} block w-20`}
                pattern="[A-Z]{3}"
                maxLength={3}
                required={!!cost}
                value={currency}
                onChange={e => setCurrency(e.target.value.toUpperCase())}
              />
            </label>
            <button className={action}>{t('保存提醒')}</button>
          </fieldset>
          <p role="status">{notice}</p>
        </form>
      )}
    </section>
  )
}

type Approval = { range: UsageRange; approvalRef: string; affected: number }
export function ClearUsage({
  range,
  t,
  refresh,
}: {
  range: UsageRange
  t: Text
  refresh: () => void
}) {
  const [pending, setPending] = useState<Approval>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Label>()
  const locked = useRef(false)
  const active = useRef(false)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      usagePort.cancelClear()
    }
  }, [])
  async function prepare(scope: UsageRange) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setMessage(undefined)
    if (!(await usageAccess.ready())) {
      setMessage('用量初始化失败，请重试。')
      locked.current = false
      setBusy(false)
      return
    }
    if (!active.current) return
    const result = await usagePort.prepareClear(scope)
    if (result.ok) setPending({ ...result.value, range: scope })
    else setMessage('操作失败，请刷新后重试。')
    locked.current = false
    setBusy(false)
  }
  async function confirm() {
    if (locked.current || !pending) return
    locked.current = true
    setBusy(true)
    const result = await usagePort.clear(pending.range, pending.approvalRef)
    setPending(undefined)
    locked.current = false
    setBusy(false)
    if (result.ok) refresh()
    else setMessage('操作失败，请刷新后重试。')
  }
  return (
    <div className={card}>
      {pending ? (
        <div role="alert" className="space-y-2">
          <p>
            {t(
              '将永久清除以下时间内所有模型和会话的统计，不受其他筛选限制。不会清除聊天、布局、分类、设置或检索缓存。'
            )}
          </p>
          <p>
            {rangeLabel(pending.range, t)} · {t('记录数')}: {pending.affected}
          </p>
          <button
            type="button"
            disabled={busy}
            className={action}
            onClick={() => {
              usagePort.cancelClear()
              setPending(undefined)
            }}
          >
            {t('取消')}
          </button>
          <button
            type="button"
            disabled={busy || !pending.affected}
            className={`${action} text-destructive ml-2`}
            onClick={confirm}
          >
            {t('确认清除')}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {(range.from || range.to) && (
            <button type="button" className={action} disabled={busy} onClick={() => prepare(range)}>
              {t('清除所选日期的统计')}
            </button>
          )}
          <button type="button" className={action} disabled={busy} onClick={() => prepare({})}>
            {t('清除全部统计')}
          </button>
        </div>
      )}
      {message && <p role="status">{t(message)}</p>}
    </div>
  )
}
