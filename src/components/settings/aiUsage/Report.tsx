import type { LocalUsageReport } from '../../../lib/aiUsage'
import type { UsageTotals } from '../../ai/contracts'
import { card, type Label, type Text } from './messages'

import { dimensions, displayKey } from './format'
const states = {
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  running: '运行中',
} as const

function Metrics({
  data,
  missing,
  t,
}: {
  data: UsageTotals
  missing?: LocalUsageReport['missing']
  t: Text
}) {
  const tokens = (value: number, absent: number | undefined) => {
    if (absent === data.requests && data.requests && !value) return t('未知')
    if (absent || (absent === undefined && data.incomplete)) return value ? `${value}*` : t('未知')
    return value
  }
  const rows: [Label, string | number][] = [
    ['活跃会话', data.sessions],
    ['任务', data.tasks],
    ['模型请求', data.requests],
    ['总 Token', tokens(data.totalTokens, undefined)],
    ['输入', tokens(data.inputTokens, missing?.inputTokens)],
    ['输出', tokens(data.outputTokens, missing?.outputTokens)],
    ['模型缓存读取', tokens(data.cachedTokens, missing?.cachedTokens)],
    ['模型缓存写入', tokens(data.cacheWriteTokens, missing?.cacheWriteTokens)],
    ['联网查询', data.searches],
    ['检索失败', data.searchFailures],
    ['检索缓存命中', data.searchCacheHits],
    ['跳过检索', data.skipped],
  ]
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-3 gap-2 xl:grid-cols-4">
        {rows.map(([label, value]) => (
          <div className="bg-muted/50 rounded-lg px-3 py-2" key={label}>
            <dt className="text-xs text-muted-foreground">{t(label)}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {data.incomplete > 0 && (
        <p className="text-amber-700 dark:text-amber-400">
          * {t('上报不完整的请求')}: {data.incomplete} · {t('仅计已上报部分，缺失不代表零消耗。')}
        </p>
      )}
      <p>
        {t('工具调用')}:{' '}
        {Object.entries(data.tools)
          .map(([key, value]) => `${key} × ${value}`)
          .join(' · ') || 0}
      </p>
      <h4 className="font-medium">{t('费用（估算，非账单）')}</h4>
      {data.costs.length
        ? data.costs.map((c, i) => (
            <p key={i} className="break-words">
              {t(c.kind === 'search' ? '搜索' : '模型')}:{' '}
              {c.estimate === null
                ? t('未知')
                : `${c.currency} ${Number(c.estimate.toPrecision(8))}`}{' '}
              · {t('覆盖请求')} {c.covered}/{c.total}
              {c.source && ` · ${t('价格来源')}: ${c.source}`}
            </p>
          ))
        : '—'}
    </div>
  )
}

function summary(data: UsageTotals, t: Text) {
  return `${t('模型请求')} ${data.requests} · ${data.incomplete && !data.totalTokens ? t('未知') : data.totalTokens} Token${data.incomplete ? '*' : ''} · ${t('联网查询')} ${data.searches}`
}

export function Report({ report, t }: { report: LocalUsageReport | null; t: Text }) {
  if (!report) return <p role="alert">{t('加载失败，请重试。')}</p>
  const time = (value: number | null) => (value ? new Date(value).toLocaleString() : t('未知'))
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {t('最早已知记录')}: {time(report.firstKnownAt)} · {t('最近更新')}: {time(report.updatedAt)}
      </p>
      {report.unknownDate && <p>{t('日期未知的记录仅计入全部时间。')}</p>}
      {report.hasHistory && <p>{t('含历史汇总，部分字段无法还原。')}</p>}
      {!report.totals.sessions ? (
        <p role="status">{t(report.hasRecords ? '没有符合筛选条件的记录。' : '暂无用量记录。')}</p>
      ) : (
        <>
          <div className={card}>
            <Metrics data={report.totals} missing={report.missing} t={t} />
          </div>
          {Object.entries({ day: '按日趋势', ...dimensions } as const).map(([by, label]) => {
            const groups = report.groups.filter(g => g.by === by)
            if (!groups.length) return null
            return (
              <section key={by} className={card}>
                <h3 className="font-semibold">{t(label)}</h3>
                {groups.map(({ key, totals }) => (
                  <details key={key ?? ''}>
                    <summary className="cursor-pointer break-all">
                      {displayKey(by, key, t)} · {summary(totals, t)}
                    </summary>
                    <Metrics data={totals} t={t} />
                  </details>
                ))}
              </section>
            )
          })}
          <section className={card}>
            <h3 className="font-semibold">{t('任务明细')}</h3>
            {report.details.map(d => (
              <details key={d.taskId}>
                <summary className="cursor-pointer break-words">
                  {time(d.startedAt)} · {displayKey('taskType', d.taskType, t)} ·{' '}
                  {t(states[d.status])} · {summary(d.totals, t)}
                </summary>
                <p>
                  {t('会话')} {displayKey('session', d.sessionRef, t)} · {t('耗时')}{' '}
                  {d.startedAt ? `${d.durationMs} ms` : t('未知')}
                </p>
                <Metrics data={d.totals} missing={d.missing} t={t} />
              </details>
            ))}
          </section>
        </>
      )}
    </>
  )
}
