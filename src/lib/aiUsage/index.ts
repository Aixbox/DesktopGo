import { invoke } from '@tauri-apps/api/core'
import {
  refuse,
  success,
  type Result,
  type UsageEvent,
  type UsageFilter,
  type UsagePort,
} from '../../components/ai/contracts/index'
import type { UsageHistorySession } from '../aiOrganizeSessions'
import { count, historyRows, merge, normalize, usageSessionRef, type Row } from './records'
import {
  usageRange,
  usageReport,
  validRange,
  within,
  type UsagePrice,
  type UsageRange,
  type LocalUsageReport,
} from './report'

export { usageSessionRef, usageRange }
export type { LocalUsageReport, UsageRange, UsagePrice }
export type { UsagePeriod } from './report'

export interface UsageBudget {
  tokens?: number
  cost?: { currency: string; amount: number }
}
export interface UsageReminder {
  kind: 'tokens' | 'cost'
  currency: string | null
  limit: number
  actual: number
  partial: boolean
}
interface Ledger {
  version: 1
  revision: number
  updatedAt: number
  imported: boolean
  rows: Record<string, Row>
  cleared: Record<string, true>
  budget: UsageBudget
  notified: Partial<Record<UsageReminder['kind'], string>>
}
const storageName = ['desktopgo', 'ai', 'usage', 'v1'].join('.')

// All windows share one WebView origin and one profile-local SQLite kv_store.
// Hold the exclusive lock across read + single atomic UPSERT; fail closed without it.
async function transact<T>(
  change: (ledger: Ledger) => Result<T> | Promise<Result<T>>
): Promise<Result<T>> {
  try {
    return await navigator.locks.request(storageName, async () => {
      const raw = await invoke<string | null>('get_layout_payload', { key: storageName })
      const ledger: Ledger =
        raw === null
          ? {
              version: 1,
              revision: 0,
              updatedAt: 0,
              imported: false,
              rows: {},
              cleared: {},
              budget: {},
              notified: {},
            }
          : JSON.parse(raw)
      if (ledger.version !== 1) return refuse('unsupported-version')
      if (
        !count(ledger.revision) ||
        !count(ledger.updatedAt) ||
        typeof ledger.imported !== 'boolean' ||
        !ledger.cleared ||
        !ledger.rows ||
        !ledger.budget ||
        !ledger.notified ||
        Array.isArray(ledger.rows) ||
        Array.isArray(ledger.cleared)
      )
        return refuse('invalid')
      const revision = ledger.revision
      const result = await change(ledger)
      if (result.ok && revision !== ledger.revision)
        await invoke<void>('set_layout_payload', {
          key: storageName,
          expectedRevision: revision,
          payload: JSON.stringify(ledger),
        })
      return result
    })
  } catch {
    return refuse('unavailable')
  }
}

function rangeKey(range: UsageRange) {
  if (
    !range ||
    Object.getPrototypeOf(range) !== Object.prototype ||
    Object.keys(range).some(k => k !== 'from' && k !== 'to') ||
    !validRange(range)
  )
    return null
  return `${range.from ?? ''}:${range.to ?? ''}`
}

function reminders(ledger: Ledger, prices: readonly UsagePrice[], now: number) {
  const range = usageRange('month', now)
  const month = range.from!
  const { tokens, cost } = ledger.budget
  const alerts: UsageReminder[] = []
  if ((!tokens || ledger.notified.tokens === month) && (!cost || ledger.notified.cost === month))
    return alerts
  const { totals } = usageReport(Object.values(ledger.rows), range, ledger.updatedAt, prices, now)
  if (tokens && totals.totalTokens >= tokens && ledger.notified.tokens !== month) {
    alerts.push({
      kind: 'tokens',
      currency: null,
      limit: tokens,
      actual: totals.totalTokens,
      partial: totals.incomplete > 0,
    })
  }
  if (cost && ledger.notified.cost !== month) {
    const actual = totals.costs.reduce(
      (sum, c) => sum + (c.currency === cost.currency ? (c.estimate ?? 0) : 0),
      0
    )
    if (actual >= cost.amount)
      alerts.push({
        kind: 'cost',
        currency: cost.currency,
        limit: cost.amount,
        actual,
        partial: totals.costs.some(c => c.currency !== cost.currency || c.covered < c.total),
      })
  }
  return alerts
}

export function createUsagePort(
  options: { now?: () => number; prices?: readonly UsagePrice[] } = {}
) {
  const now = options.now ?? Date.now
  const prices = options.prices ?? []
  let generation = 0
  let approval: { ref: string; range: string; revision: number; expires: number } | undefined
  function cancelClear() {
    generation++
    approval = undefined
  }
  function changed(ledger: Ledger) {
    ledger.revision++
    ledger.updatedAt = now()
  }
  async function record(event: UsageEvent): Promise<Result<null>> {
    let next: Row
    try {
      next = await normalize(
        event.kind === 'model'
          ? { ...event, reported: { ...event.reported }, missing: [...event.missing] }
          : { ...event }
      )
    } catch {
      return refuse('invalid')
    }
    return transact(ledger => {
      if (ledger.cleared[next.id]) return success(null)
      const previous = ledger.rows[next.id]
      const row = previous ? merge(previous, next) : next
      if (!row) return refuse('conflict')
      if (previous && JSON.stringify(previous) === JSON.stringify(row)) return success(null)
      ledger.rows[row.id] = row
      // Once live metering starts, never backfill those same turns from chat history.
      ledger.imported = true
      changed(ledger)
      return success(null)
    })
  }
  async function load(
    filter: UsageFilter = usageRange('7d', now())
  ): Promise<Result<LocalUsageReport>> {
    if (
      !filter ||
      !validRange(filter) ||
      Object.values(filter).some(v => v !== undefined && typeof v !== 'string')
    )
      return refuse('invalid')
    const selection = { ...filter }
    if (selection.sessionRef) {
      try {
        selection.sessionRef = await usageSessionRef(selection.sessionRef)
      } catch {
        return refuse('invalid')
      }
    }
    return transact(ledger =>
      success(usageReport(Object.values(ledger.rows), selection, ledger.updatedAt, prices, now()))
    )
  }
  /** Call from startup before subscribing to live usage. The loader is never called on replay. */
  function importHistory(read: () => Promise<readonly UsageHistorySession[]>) {
    return transact(async ledger => {
      if (ledger.imported) return success({ imported: 0 })
      const rows = await historyRows(await read())
      for (const row of rows) ledger.rows[row.id] = row
      ledger.imported = true
      changed(ledger)
      return success({ imported: rows.length })
    })
  }
  // UI only: prepare on the first click, display the exact range and affected count,
  // pass ref to clear only after the second click. Never expose these methods to tools.
  function prepareClear(range: UsageRange) {
    const scope = rangeKey(range)
    const snapshot = { ...range }
    cancelClear()
    const current = generation
    return transact(ledger => {
      if (!scope) return refuse('invalid')
      if (current !== generation) return refuse('cancelled')
      const ref = crypto.randomUUID()
      approval = { ref, range: scope, revision: ledger.revision, expires: now() + 120000 }
      return success({
        approvalRef: ref,
        affected: Object.values(ledger.rows).filter(r => within(r, snapshot)).length,
      })
    })
  }
  async function clear(
    range: UsageRange,
    approvalRef: string
  ): Promise<Result<{ removed: number }>> {
    const token = approval
    cancelClear()
    if (!token || approvalRef !== token.ref || token.range !== rangeKey(range))
      return refuse('confirmation-required')
    const snapshot = { ...range }
    return transact(ledger => {
      if (token.expires <= now()) return refuse('expired')
      if (token.revision !== ledger.revision) return refuse('conflict')
      let removed = 0
      for (const row of Object.values(ledger.rows)) {
        if (!within(row, snapshot)) continue
        if (row.kind !== 'history') ledger.cleared[row.id] = true
        delete ledger.rows[row.id]
        removed++
      }
      ledger.imported = true
      changed(ledger)
      return success({ removed })
    })
  }
  function setBudget({ tokens, cost }: UsageBudget) {
    const budget: UsageBudget = {
      tokens,
      cost: cost && { currency: cost.currency, amount: cost.amount },
    }
    return transact(ledger => {
      if (
        (tokens !== undefined && (!count(tokens) || !tokens)) ||
        (budget.cost !== undefined &&
          (!budget.cost ||
            !Number.isFinite(budget.cost.amount) ||
            budget.cost.amount <= 0 ||
            typeof budget.cost.currency !== 'string' ||
            !/^[A-Z]{3}$/.test(budget.cost.currency)))
      )
        return refuse('invalid')
      if (tokens !== ledger.budget.tokens) delete ledger.notified.tokens
      if (
        budget.cost?.amount !== ledger.budget.cost?.amount ||
        budget.cost?.currency !== ledger.budget.cost?.currency
      )
        delete ledger.notified.cost
      ledger.budget = budget
      ledger.revision++
      return success(null)
    })
  }
  function takeReminders() {
    return transact(ledger => {
      const time = now()
      const alerts = reminders(ledger, prices, time)
      for (const alert of alerts) ledger.notified[alert.kind] = usageRange('month', time).from!
      if (alerts.length) ledger.revision++
      return success(alerts)
    })
  }
  const port = { record, load, clear } satisfies UsagePort
  return {
    ...port,
    importHistory,
    prepareClear,
    cancelClear,
    getBudget: () => transact(ledger => success(ledger.budget)),
    setBudget,
    takeReminders,
  }
}
export const usagePort = createUsagePort()
