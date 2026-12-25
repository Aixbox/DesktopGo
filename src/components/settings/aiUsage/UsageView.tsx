import { useEffect, useMemo, useState } from 'react'
import { usageAccess } from './ready'
import { usageRange, type LocalUsageReport, type UsagePeriod } from '../../../lib/aiUsage'
import type { UsageFilter } from '../../ai/contracts'
import { action, card, control, type Text } from './messages'
import { Report } from './Report'
import { Budget, ClearUsage } from './Controls'
import { dimensions, displayKey, rangeLabel } from './format'

const periods = {
  today: '今天',
  '7d': '最近 7 天',
  '30d': '最近 30 天',
  month: '本月',
  all: '全部时间',
  custom: '自定义',
} as const
const facets = Object.keys(dimensions) as (keyof typeof dimensions)[]
export function UsageView({ initial, t }: { initial?: UsageFilter; t: Text }) {
  const [period, setPeriod] = useState<UsagePeriod | 'custom'>(
    initial?.from || initial?.to ? 'custom' : initial?.sessionRef ? 'all' : '7d'
  )
  const [from, setFrom] = useState(initial?.from ?? usageRange().from)
  const [to, setTo] = useState(initial?.to ?? usageRange().to)
  const [selection, setSelection] = useState<UsageFilter>(() => ({
    provider: initial?.provider,
    model: initial?.model,
    taskType: initial?.taskType,
    sessionRef: initial?.sessionRef,
  }))
  const [refresh, setRefresh] = useState(0)
  const [cleared, setCleared] = useState(false)
  const query = useMemo(() => {
    const range = period === 'custom' ? { from, to } : usageRange(period)
    return { range, filter: { ...selection, ...range }, refresh }
  }, [period, from, to, selection, refresh])
  const valid = period !== 'custom' || !!(from && to && from <= to)
  const [result, setResult] = useState<{ query: typeof query; report: LocalUsageReport | null }>()
  const [groups, setGroups] = useState<LocalUsageReport['groups']>([])
  useEffect(() => {
    let live = true
    void usageAccess.load({}).then(all => {
      if (live) setGroups(all.ok ? all.value.groups : [])
    })
    return () => {
      live = false
    }
  }, [refresh])
  useEffect(() => {
    if (!valid) return
    let live = true
    void usageAccess.load(query.filter).then(data => {
      if (live) setResult({ query, report: data.ok ? data.value : null })
    })
    return () => {
      live = false
    }
  }, [query, valid])
  return (
    <section className="space-y-4 text-sm">
      <h2 className="text-lg font-semibold">{t('用量统计')}</h2>
      <p>
        {t(
          '仅统计本机调用，不代表服务商账户总用量。按请求发起的本地日期统计；输入已含模型缓存读写。'
        )}
      </p>
      <div className={card} onChange={() => setCleared(false)}>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t('日期范围')}
            className={control}
            value={period}
            onChange={e => setPeriod(e.target.value as keyof typeof periods)}
          >
            {Object.entries(periods).map(([key, label]) => (
              <option value={key} key={key}>
                {t(label)}
              </option>
            ))}
          </select>
          {period === 'custom' ? (
            <>
              <input
                aria-label={t('开始日期')}
                type="date"
                className={control}
                value={from}
                onChange={e => setFrom(e.target.value)}
              />
              <input
                aria-label={t('结束日期')}
                type="date"
                className={control}
                value={to}
                onChange={e => setTo(e.target.value)}
              />
            </>
          ) : (
            <span>{rangeLabel(query.range, t)}</span>
          )}
          <button
            type="button"
            className={action}
            onClick={() => {
              setCleared(false)
              setRefresh(v => v + 1)
            }}
          >
            {t('刷新')}
          </button>
        </div>
        <div className="flex flex-wrap gap-2">
          {facets.map(by => {
            const field = by === 'session' ? 'sessionRef' : by
            const values = new Set(groups.flatMap(g => (g.by === by && g.key ? [g.key] : [])))
            const current = selection[field] ?? ''
            if (current) values.add(current)
            return (
              <label key={by}>
                {t(dimensions[by])}
                <select
                  className={`${control} block max-w-44`}
                  value={current}
                  onChange={e =>
                    setSelection({ ...selection, [field]: e.target.value || undefined })
                  }
                >
                  <option value="">{t(by === 'session' ? '全部会话' : '全部')}</option>
                  {[...values].sort().map(v => (
                    <option key={v} value={v}>
                      {displayKey(by, v, t)}
                    </option>
                  ))}
                </select>
              </label>
            )
          })}
        </div>
      </div>
      {cleared && <p role="status">{t('已清除统计')}</p>}
      {!valid ? (
        <p role="alert">{t('请选择有效的日期范围。')}</p>
      ) : result?.query !== query ? (
        <p role="status">{t('加载中…')}</p>
      ) : (
        <Report report={result.report} t={t} />
      )}
      {result?.report && <Budget t={t} />}
      {valid && result?.query === query && result.report?.hasRecords && (
        <ClearUsage
          range={query.range}
          t={t}
          refresh={() => {
            setCleared(true)
            setRefresh(v => v + 1)
          }}
        />
      )}
    </section>
  )
}
