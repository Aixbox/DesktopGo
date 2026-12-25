import type {
  CostCoverage,
  UsageFilter,
  UsageReport,
  UsageTotals,
  TokenCounts,
} from '../../components/ai/contracts'
import { fields, type Row } from './records'

export type UsageRange = Pick<UsageFilter, 'from' | 'to'>
export type UsagePeriod = 'today' | '7d' | '30d' | 'month' | 'all'
export type UsagePrice = {
  provider: string
  currency: string
  source: string
  validFrom: number
  validUntil: number // exclusive; supply only verified rates, never Pi placeholder zeros
} & (
  | { kind: 'model'; model: string; perMillion: TokenCounts }
  | { kind: 'search'; perRequest: number }
)

function day(ms: number) {
  const date = new Date(ms)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(n => String(n).padStart(2, '0'))
    .join('-')
}
export function usageRange(period: UsagePeriod = '7d', now = Date.now()): UsageRange {
  if (period === 'all') return {}
  const start = new Date(now)
  if (period === 'month') start.setDate(1)
  else start.setDate(start.getDate() - (period === '7d' ? 6 : period === '30d' ? 29 : 0))
  return { from: day(start.getTime()), to: day(now) }
}
export function validRange({ from, to }: UsageRange) {
  return (
    [from, to].every(
      value =>
        value === undefined ||
        (typeof value === 'string' &&
          /^\d{4}-\d\d-\d\d$/.test(value) &&
          day(Date.parse(`${value}T12:00:00`)) === value)
    ) && !(from && to && from > to)
  )
}
export function within(row: Row, { from, to }: UsageRange) {
  if (!from && !to) return true
  if (!row.startedAt) return false
  const date = day(row.startedAt)
  return (!from || date >= from) && (!to || date <= to)
}

function complete(r: Partial<TokenCounts>): r is TokenCounts {
  return (
    fields.every(k => r[k] !== undefined) && r.cachedTokens! + r.cacheWriteTokens! <= r.inputTokens!
  )
}
function rate(value: number) {
  return Number.isFinite(value) && value >= 0
}
function estimate(row: Row, prices: readonly UsagePrice[]) {
  if (row.kind !== 'model' && row.kind !== 'search') return null
  if (row.kind === 'search' && row.provider === 'unknown') return null
  const matches = prices.filter(
    p =>
      p.kind === row.kind &&
      p.provider === row.provider &&
      (p.kind === 'search' || (row.kind === 'model' && p.model === row.model)) &&
      p.validFrom <= row.startedAt &&
      row.startedAt < p.validUntil
  )
  const p = matches[0]
  if (matches.length !== 1 || !p.source.trim() || !/^[A-Z]{3}$/.test(p.currency)) return null
  if (p.kind === 'search' && rate(p.perRequest)) return { price: p, amount: p.perRequest }
  if (
    p.kind !== 'model' ||
    row.kind !== 'model' ||
    !complete(row.reported) ||
    !fields.every(k => rate(p.perMillion[k]))
  )
    return null
  const { inputTokens, outputTokens, cachedTokens, cacheWriteTokens } = row.reported
  const u = p.perMillion
  const amount =
    ((inputTokens - cachedTokens - cacheWriteTokens) * u.inputTokens +
      outputTokens * u.outputTokens +
      cachedTokens * u.cachedTokens +
      cacheWriteTokens * u.cacheWriteTokens) /
    1e6
  return rate(amount) ? { price: p, amount } : null
}

function summarize(rows: Row[], prices: readonly UsagePrice[]) {
  const costs: CostCoverage[] = []
  function charge(row: Row, kind: CostCoverage['kind'], n: number) {
    if (!n) return
    const quote = estimate(row, prices)
    const currency = quote?.price.currency ?? null
    const source = quote?.price.source ?? null
    let group = costs.find(c => c.kind === kind && c.currency === currency && c.source === source)
    if (!group) {
      group = { kind, currency, source, estimate: null, covered: 0, total: 0 }
      costs.push(group)
    }
    group.total += n
    if (quote) {
      group.covered += n
      group.estimate = (group.estimate ?? 0) + quote.amount
    }
  }
  const tools = new Map<string, number>()
  const tasks = new Set<string>()
  const missing = { inputTokens: 0, outputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 }
  // Coverage is about supplied fields, not their numeric values or pricing completeness.
  // Legacy rollups may contain a known total but no request count or breakdown.
  const absent = { ...missing, totalTokens: 0 }
  let samples = 0
  const totals: UsageTotals = {
    sessions: new Set(rows.map(r => r.sessionRef)).size,
    tasks: 0,
    requests: 0,
    incomplete: 0,
    totalTokens: 0,
    ...missing,
    searches: 0,
    searchFailures: 0,
    searchCacheHits: 0,
    skipped: 0,
    tools: {},
    costs,
  }
  for (const row of rows) {
    if (row.kind !== 'history' || row.startedAt || row.requests || Object.keys(row.reported).length)
      tasks.add(row.taskId)
    switch (row.kind) {
      case 'model':
      case 'history': {
        const n = row.kind === 'model' ? 1 : (row.requests ?? 0)
        totals.requests += n
        samples++
        // Older ledgers and archive-only rows store an explicit total. New
        // projections omit it if either input or output could not be recovered.
        if (row.kind === 'model' || row.total === undefined) {
          if (row.reported.inputTokens === undefined) absent.totalTokens++
          if (row.reported.outputTokens === undefined) absent.totalTokens++
        }
        if (row.kind === 'history' || !complete(row.reported)) totals.incomplete += n
        for (const k of fields) {
          totals[k] += row.reported[k] ?? 0
          if (row.reported[k] === undefined) {
            missing[k] += n
            absent[k]++
          }
        }
        totals.totalTokens +=
          row.kind === 'history' && row.total !== undefined
            ? row.total
            : (row.reported.inputTokens ?? 0) + (row.reported.outputTokens ?? 0)
        charge(row, 'model', n)
        break
      }
      case 'tool':
        tools.set(row.capabilityId, (tools.get(row.capabilityId) ?? 0) + 1)
        break
      case 'search':
        if (row.disposition === 'sent') {
          totals.searches++
          if (row.status === 'failed') totals.searchFailures++
          charge(row, 'search', 1)
        } else if (row.disposition === 'cache') totals.searchCacheHits++
        else totals.skipped++
    }
  }
  totals.tasks = tasks.size
  totals.tools = Object.fromEntries(tools)
  costs.sort((a, b) => a.kind.localeCompare(b.kind))
  function status(count: number, expected = samples): 'known' | 'unknown' | 'partial' {
    return !count ? 'known' : count === expected ? 'unknown' : 'partial'
  }
  const coverage = {
    totalTokens: status(absent.totalTokens, samples * 2),
    inputTokens: status(absent.inputTokens),
    outputTokens: status(absent.outputTokens),
    cachedTokens: status(absent.cachedTokens),
    cacheWriteTokens: status(absent.cacheWriteTokens),
  }
  return { totals, missing, coverage }
}

function partition<T>(rows: Row[], key: (row: Row) => T) {
  const result = new Map<T, Row[]>()
  for (const row of rows) {
    const value = key(row)
    const bucket = result.get(value) ?? []
    bucket.push(row)
    result.set(value, bucket)
  }
  return result
}

// W06 describes a search purpose (e.g. organize), not the enclosing W01 task.
// Resolve before filtering so a previous day's task also classifies today's events.
// Until the task arrives, prefer the earliest model, then tool, then search.
function taskTypes(rows: Row[]) {
  const priority = { task: 0, history: 0, model: 1, tool: 2, search: 3 }
  const owners = new Map<string, Row>()
  for (const row of rows) {
    const current = owners.get(row.taskId)
    if (current) {
      const order =
        priority[row.kind] - priority[current.kind] ||
        row.startedAt - current.startedAt ||
        row.id.localeCompare(current.id)
      if (order >= 0) continue
    }
    owners.set(row.taskId, row)
  }
  return (row: Row) => owners.get(row.taskId)?.taskType ?? row.taskType
}

export function usageReport(
  all: Row[],
  filter: UsageFilter,
  updatedAt: number,
  prices: readonly UsagePrice[],
  now: number
) {
  const byId = new Map(all.map(r => [r.id, r]))
  const taskTypeFor = taskTypes(all)
  function origin(row: Row) {
    const tool = row.kind === 'search' && row.tool ? byId.get(row.tool) : row
    const model = tool?.kind === 'tool' && tool.request ? byId.get(tool.request) : tool
    return model?.taskId === row.taskId && (model.kind === 'model' || model.kind === 'history')
      ? model
      : undefined
  }
  const provider = (row: Row) => {
    const model = origin(row)
    return row.kind === 'search' ? row.provider : model?.kind === 'model' ? model.provider : null
  }
  const model = (row: Row) => origin(row)?.model ?? null
  const selected = all.filter(
    row =>
      within(row, filter) &&
      (!filter.sessionRef || filter.sessionRef === row.sessionRef) &&
      (!filter.taskType || filter.taskType === taskTypeFor(row)) &&
      (!filter.provider || filter.provider === provider(row)) &&
      (!filter.model || filter.model === model(row))
  )
  const groups: (Pick<UsageReport['groups'][number], 'by' | 'key'> &
    ReturnType<typeof summarize>)[] = []
  function group(by: UsageReport['groups'][number]['by'], keyFor: (row: Row) => string | null) {
    const source =
      by === 'provider' || by === 'model' ? selected.filter(r => r.kind !== 'task') : selected
    for (const [key, rows] of partition(source, keyFor))
      groups.push({ by, key, ...summarize(rows, prices) })
  }
  group('day', r => (r.startedAt ? day(r.startedAt) : null))
  groups.sort((a, b) => (a.key ?? '').localeCompare(b.key ?? ''))
  group('provider', provider)
  group('model', model)
  group('taskType', taskTypeFor)
  group('session', r => r.sessionRef)
  const details = [...partition(selected, r => r.taskId)]
    .flatMap(([taskId, rows]) => {
      const summary = summarize(rows, prices)
      if (!summary.totals.tasks) return []
      const task = byId.get(taskId)
      const last =
        task?.kind === 'task' ? task : rows.reduce((a, b) => (a.occurredAt > b.occurredAt ? a : b))
      const { sessionRef, status } = last
      const taskType = taskTypeFor(last)
      const startedAt = rows.reduce((t, r) => Math.min(t, r.startedAt), last.startedAt)
      const durationMs = Math.max(0, (status === 'running' ? now : last.occurredAt) - startedAt)
      return [{ taskId, sessionRef, taskType, status, startedAt, durationMs, ...summary }]
    })
    .sort((a, b) => b.startedAt - a.startedAt)
  const first = all.reduce((min, r) => (r.startedAt ? Math.min(min, r.startedAt) : min), Infinity)
  return {
    updatedAt,
    filter,
    groups,
    details,
    ...summarize(selected, prices),
    hasRecords: all.length > 0,
    firstKnownAt: Number.isFinite(first) ? first : null,
    hasHistory: selected.some(r => r.kind === 'history'),
    unknownDate: all.some(r => !r.startedAt),
  }
}
export type LocalUsageReport = ReturnType<typeof usageReport>
