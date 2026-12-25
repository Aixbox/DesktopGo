import type { TokenCounts, UsageEvent, UsageStatus } from '../../components/ai/contracts'
import type { UsageHistorySession } from '../aiOrganizeSessions'

export const fields = ['inputTokens', 'outputTokens', 'cachedTokens', 'cacheWriteTokens'] as const
export type Row = {
  id: string
  sessionRef: string
  taskId: string
  taskType: string
  startedAt: number
  occurredAt: number
  status: UsageStatus
} & (
  | { kind: 'task' }
  | { kind: 'model'; provider: string | null; model: string | null; reported: Partial<TokenCounts> }
  | { kind: 'tool'; capabilityId: string; request: string | null }
  | {
      kind: 'search'
      provider: string
      disposition: 'sent' | 'cache' | 'skipped'
      tool: string | null
    }
  | {
      kind: 'history'
      model: string | null
      requests?: number
      reported: Partial<TokenCounts>
      total?: number
    }
)

export function count(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
}

// Only identifiers from the trusted runtime, never an endpoint, tool arguments or display text.
function identifier(value: unknown, model = false) {
  if (
    typeof value !== 'string' ||
    value.length > 160 ||
    /^(sk-|key-|bearer|ghp_|AKIA)/i.test(value)
  )
    return null
  const pattern = model ? /^[\w.-]+(?:\/[\w.-]+)?(?::[\w.-]+)?$/ : /^[\w.-]+$/
  return pattern.test(value) && !value.includes('..') ? value : null
}

// W06 passes the trusted receiver label, not an ID. Never derive a provider
// from an arbitrary hostname or URL supplied in that field.
function searchProvider(value: string) {
  if (value === 'Exa (api.exa.ai)') return 'exa'
  const id = identifier(value)
  return id && /^[a-zA-Z0-9_-]+$/.test(id) ? id : 'unknown'
}

async function digest(namespace: string, value: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024)
    throw new Error('invalid id')
  const bytes = new TextEncoder().encode(`DesktopGo/usage/v1/${namespace}/${value}`)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function usageSessionRef(id: string) {
  return typeof id === 'string' && /^us:[a-f0-9]{64}$/.test(id)
    ? id
    : `us:${await digest('session', id)}`
}

function counts(data: Partial<TokenCounts>, missing: readonly string[] = []) {
  const result: Partial<TokenCounts> = {}
  for (const key of fields) {
    const n = data[key]
    if (count(n) && !missing.includes(key)) result[key] = n
  }
  return result
}

export async function normalize(event: UsageEvent): Promise<Row> {
  const { startedAt, occurredAt, status } = event
  const taskType = identifier(event.taskType)
  if (
    !taskType ||
    !count(startedAt) ||
    !startedAt ||
    !count(occurredAt) ||
    occurredAt < startedAt ||
    occurredAt > 253402300799999 ||
    !['running', 'completed', 'cancelled', 'failed'].includes(status)
  )
    throw new Error('invalid event')
  const sessionRef = await usageSessionRef(event.sessionRef)
  const taskId = await digest(sessionRef, event.taskId)
  const base = { sessionRef, taskId, taskType, startedAt, occurredAt, status }
  switch (event.kind) {
    case 'task':
      return { ...base, kind: 'task', id: taskId }
    case 'model':
      return {
        ...base,
        kind: 'model',
        id: await digest('model', event.requestId),
        provider: identifier(event.provider),
        model: identifier(event.model, true),
        reported: counts(event.reported, event.missing),
      }
    case 'tool':
      return {
        ...base,
        kind: 'tool',
        id: await digest('tool', event.toolCallId),
        capabilityId: identifier(event.capabilityId) ?? 'unknown',
        request: event.requestId ? await digest('model', event.requestId) : null,
      }
    case 'search': {
      if (!['sent', 'cache', 'skipped'].includes(event.disposition))
        throw new Error('invalid disposition')
      return {
        ...base,
        kind: 'search',
        id: await digest(`search/${taskId}`, event.queryId),
        provider: searchProvider(event.provider),
        disposition: event.disposition,
        tool: event.toolCallId ? await digest('tool', event.toolCallId) : null,
      }
    }
    default:
      throw new Error('invalid kind')
  }
}

// Snapshots, not deltas. A delayed running event may fill gaps but never replace a final report.
export function merge(previous: Row, next: Row): Row | null {
  if (
    previous.kind !== next.kind ||
    previous.taskId !== next.taskId ||
    previous.startedAt !== next.startedAt ||
    previous.taskType !== next.taskType ||
    (previous.kind === 'model' &&
      next.kind === 'model' &&
      ((previous.provider && next.provider && previous.provider !== next.provider) ||
        (previous.model && next.model && previous.model !== next.model))) ||
    (previous.kind === 'search' &&
      next.kind === 'search' &&
      previous.disposition !== next.disposition)
  )
    return null
  const wins =
    (previous.status === 'running') !== (next.status === 'running')
      ? previous.status === 'running'
      : next.occurredAt > previous.occurredAt
  const winner = wins ? next : previous
  if (previous.kind !== 'model' || next.kind !== 'model') return winner
  const [low, high] = wins ? [previous, next] : [next, previous]
  return {
    ...high,
    provider: high.provider ?? low.provider,
    model: high.model ?? low.model,
    reported: counts({ ...low.reported, ...high.reported }),
  }
}

// Take one pre-metering snapshot. Old turns have no request IDs, provider, price or
// per-request timestamps; never fabricate N separate requests or charge for them.
export async function historyRows(sessions: readonly UsageHistorySession[]) {
  const rows = new Map<string, Row>()
  // A replayed session or a turn duplicated across archive and live lists must
  // not make the entire archive appear to be an additional legacy residual.
  const archives = new Map<string, { total: number; ids: Set<string> }>()
  for (const session of sessions) {
    const sessionRef = await usageSessionRef(session.id)
    const aggregate = archives.get(sessionRef) ?? { total: 0, ids: new Set<string>() }
    if (count(session.archivedTokens))
      aggregate.total = Math.max(aggregate.total, session.archivedTokens)
    archives.set(sessionRef, aggregate)
    const archive = new Set(session.archivedMessages)
    for (const message of [...archive, ...session.messages]) {
      const usage = message.usage
      if (!usage || message.role !== 'assistant') continue
      const id = await digest(`history/${sessionRef}`, message.id)
      if (archive.has(message)) aggregate.ids.add(id)
      if (rows.has(id)) continue
      const reported = counts(usage)
      const { inputTokens, outputTokens } = reported
      const known = (inputTokens ?? 0) + (outputTokens ?? 0)
      const total = count(usage.totalTokens)
        ? usage.totalTokens
        : inputTokens !== undefined && outputTokens !== undefined
          ? known
          : undefined
      const requests = count(usage.requests) ? usage.requests : undefined
      if (total === undefined && requests === undefined && !Object.keys(reported).length) continue
      const startedAt =
        count(message.createdAt) && message.createdAt <= 253402300799999 ? message.createdAt : 0
      rows.set(id, {
        id,
        sessionRef,
        taskId: id,
        kind: 'history',
        taskType: 'history',
        startedAt,
        occurredAt: startedAt,
        status:
          message.status === 'failed'
            ? 'failed'
            : message.status === 'interrupted' || message.status === 'running'
              ? 'cancelled'
              : 'completed',
        // Do not accept qualified model names from historical data: a relative
        // path can otherwise masquerade as a provider/model identifier.
        model: identifier(usage.model),
        requests,
        reported,
        total,
      })
    }
  }
  for (const [sessionRef, aggregate] of archives) {
    let total = aggregate.total
    for (const id of aggregate.ids) {
      const row = rows.get(id)
      if (row?.kind === 'history')
        total -= row.total ?? (row.reported.inputTokens ?? 0) + (row.reported.outputTokens ?? 0)
    }
    if (total > 0) {
      const id = await digest('legacy', sessionRef)
      rows.set(id, {
        id,
        sessionRef,
        taskId: id,
        kind: 'history',
        taskType: 'history',
        startedAt: 0,
        occurredAt: 0,
        status: 'completed',
        model: null,
        reported: {},
        total,
      })
    }
  }
  return [...rows.values()]
}
