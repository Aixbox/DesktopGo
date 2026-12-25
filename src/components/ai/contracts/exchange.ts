import type { AgentUsage } from '../agentContext'
import {
  AI_CONTRACT_VERSION,
  type PlanRef,
  type Refusal,
  type Result,
  type ExecutionRequest,
} from './capability'
import type { ManualEdit, SettingKey } from './plan'

export interface Clarification {
  taskId: string
  questionId: string
  prompt: string
  candidateIds: readonly string[]
  options: readonly { id: string; label: string }[]
  multiple: boolean
  allowText: boolean
  allowSkip: boolean
}
export type Answer = Pick<Clarification, 'taskId' | 'questionId'> &
  (
    | { kind: 'skip' }
    | { kind: 'text'; text: string }
    | { kind: 'select'; optionIds: readonly string[] }
  )
/** Local W06 view only; authorization is confirmed separately, not via Answer. */
export interface SearchConsent {
  taskId: string
  provider: string
  authorizationVersion: number
  policy: 'off' | 'ask' | 'public-auto' | 'once' | 'denied'
  queries: readonly { queryId: string; objectIds: readonly string[]; keywords: string }[]
  allowedQueryIds: readonly string[]
}
export interface ClassificationEvidence {
  objectIds: readonly string[]
  product: string
  categoryId: string | null
  destinationId: string | null
  origin: 'user' | 'local' | 'web' | 'cache' | 'uncertain'
  reason: string
  sources: readonly { title: string; url: string }[]
  queriedAt: number | null
  queryId: string | null
}
/** W06 resolves the locally stored approved query by ID and rechecks its grant on delivery. */
export interface ClassificationPort {
  lookup(
    queryId: string,
    request: ExecutionRequest
  ): Promise<Result<readonly ClassificationEvidence[]>>
}
export interface ClassificationDecision {
  objectId: string
  action: 'accept' | 'override' | 'stay' | 'skip'
  categoryId: string | null
  destinationId: string | null
}

/** Unix ms; anonymous IDs only. No free-form text, queries or raw tool arguments. */
export type UsageStatus = 'running' | 'completed' | 'failed' | 'cancelled'
export type TokenCounts = Pick<
  AgentUsage,
  'inputTokens' | 'outputTokens' | 'cachedTokens' | 'cacheWriteTokens'
>
interface UsageBase {
  eventId: string
  taskId: string
  sessionRef: string
  taskType: string
  startedAt: number
  occurredAt: number
  status: UsageStatus
}
export type UsageEvent = UsageBase &
  (
    | { kind: 'task' }
    | {
        kind: 'model'
        requestId: string
        provider: string | null
        model: string | null
        reported: Partial<TokenCounts>
        missing: readonly (keyof TokenCounts)[]
      }
    | { kind: 'tool'; toolCallId: string; requestId: string | null; capabilityId: string }
    | {
        kind: 'search'
        queryId: string
        toolCallId: string | null
        provider: string
        disposition: 'sent' | 'cache' | 'skipped'
      }
  )
/** Inclusive local YYYY-MM-DD. Omitted filters are unrestricted. */
export interface UsageFilter {
  from?: string
  to?: string
  sessionRef?: string
  provider?: string
  model?: string
  taskType?: string
}
export interface CostCoverage {
  kind: 'model' | 'search'
  currency: string | null
  source: string | null
  estimate: number | null
  covered: number
  total: number
}
export interface UsageTotals extends TokenCounts {
  sessions: number
  tasks: number
  requests: number
  incomplete: number
  totalTokens: number
  searches: number
  searchFailures: number
  searchCacheHits: number
  skipped: number
  tools: Record<string, number>
  costs: readonly CostCoverage[]
}
export interface UsageReport {
  updatedAt: number
  filter: UsageFilter
  totals: UsageTotals
  groups: readonly {
    by: 'day' | 'provider' | 'model' | 'taskType' | 'session'
    key: string | null
    totals: UsageTotals
  }[]
  details: readonly (Pick<
    UsageBase,
    'taskId' | 'sessionRef' | 'taskType' | 'status' | 'startedAt'
  > & { durationMs: number; totals: UsageTotals })[]
}
export interface UsagePort {
  record(event: UsageEvent): Promise<Result<null>>
  load(filter: UsageFilter): Promise<Result<UsageReport>>
  /** Local UI only. Verify single-use confirmation reference against exact range. */
  clear(
    range: Pick<UsageFilter, 'from' | 'to'>,
    approvalRef: string
  ): Promise<Result<{ removed: number }>>
}
export type Navigation =
  | { page: 'usage'; filter: UsageFilter }
  | { page: 'setting'; key: SettingKey }
  | { page: 'web' }
  | { page: 'session'; sessionRef: string }
export const AI_WINDOW_EVENT = 'desktopgo:ai:v1' as const
/** Notifications/requests, never authority. Preserve messageId across retries. */
export type WindowEvent = {
  version: typeof AI_CONTRACT_VERSION
  messageId: string
  taskId: string
} & (
  | { kind: 'navigate'; target: Navigation }
  | { kind: 'answer'; answer: Answer }
  | { kind: 'edit'; edit: ManualEdit }
  | { kind: 'preview' | 'exit-preview' | 'changed' | 'request-apply'; plan: PlanRef }
  | { kind: 'cancel' }
  | { kind: 'rejected'; reason: Refusal }
)
/** One per receiving session. Host must still deduplicate commits durably by plan revision. */
export function createEventInbox() {
  const seen = new Set<string>()
  return (event: WindowEvent) => {
    if (event.version !== AI_CONTRACT_VERSION || !event.messageId || seen.has(event.messageId))
      return false
    seen.add(event.messageId)
    return true
  }
}
