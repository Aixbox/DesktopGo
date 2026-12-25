import type { AgentEvent } from '@earendil-works/pi-agent-core'
import type { Usage } from '@earendil-works/pi-ai'
import type { Clarification, Refusal, TokenCounts, UsageEvent, UsageStatus } from '../contracts'

export type RuntimeEvent = { taskId: string } & (
  | { kind: 'queue'; id: string; state: 'queued' | 'started' | 'cancelled' | 'steered' }
  | { kind: 'clarify'; question: Clarification }
  | { kind: 'progress'; phase: 'model' | 'stopped' | 'completed' | 'failed' }
  | { kind: 'result'; capabilityId: string; toolCallId: string; reason?: Refusal }
)
export interface Observers {
  taskType?: string
  onEvent?: (event: RuntimeEvent) => void
  onUsage?: (event: UsageEvent) => unknown
}

const fields = ['inputTokens', 'outputTokens', 'cachedTokens', 'cacheWriteTokens'] as const
function tokens(usage?: Usage) {
  const reported: Partial<TokenCounts> = {}
  const count = (v: number) => Number.isSafeInteger(v) && v >= 0
  // Pi uses an all-zero report for missing provider usage.
  if (usage && (usage.input || usage.output || usage.cacheRead || usage.cacheWrite)) {
    if (count(usage.cacheRead)) reported.cachedTokens = usage.cacheRead
    if (count(usage.cacheWrite)) reported.cacheWriteTokens = usage.cacheWrite
    if (count(usage.output)) reported.outputTokens = usage.output
    if (count(usage.input) && usage.input + usage.cacheRead + usage.cacheWrite > 0)
      reported.inputTokens = usage.input + usage.cacheRead + usage.cacheWrite
  }
  return { reported, missing: fields.filter(k => reported[k] === undefined) }
}

function refusal(text?: string): Refusal {
  const reasons: Refusal[] = [
    'denied',
    'protected',
    'expired',
    'invalid',
    'budget',
    'missing',
    'conflict',
    'unavailable',
    'confirmation-required',
    'failed',
    'cancelled',
    'timeout',
    'unsupported-version',
    'partial',
  ]
  return reasons.find(reason => reason === text) ?? 'invalid'
}

export function createMeter(
  options: Observers,
  taskId: string,
  sessionRef: string,
  provider: string,
  model: string
) {
  const startedAt = Date.now()
  const base = { taskId, sessionRef, taskType: options.taskType ?? 'chat' }
  let request: { requestId: string; startedAt: number } | undefined
  let requestId: string | null = null
  let tool: { toolCallId: string; startedAt: number; capabilityId: string } | undefined
  const pending: Promise<unknown>[] = []
  const observed = new WeakSet<AgentEvent>()
  function record(event: UsageEvent) {
    if (options.onUsage)
      pending.push(
        Promise.resolve()
          .then(() => options.onUsage?.(event))
          .catch(() => undefined)
      )
  }
  function finishRequest(status: UsageStatus, usage?: Usage) {
    if (!request) return
    record({
      ...base,
      ...request,
      kind: 'model',
      eventId: `model:${request.requestId}`,
      status,
      occurredAt: Date.now(),
      provider,
      model,
      ...tokens(usage),
    })
    request = undefined
  }
  function finishTool(status: UsageStatus, reason?: Refusal) {
    if (!tool) return
    const { toolCallId, capabilityId } = tool
    record({
      ...base,
      ...tool,
      kind: 'tool',
      eventId: `tool:${toolCallId}`,
      requestId,
      status,
      occurredAt: Date.now(),
    })
    tool = undefined
    options.onEvent?.({ kind: 'result', taskId, toolCallId, capabilityId, reason })
  }
  return {
    sent(id: string) {
      finishRequest('failed') // transport retry; no final assistant message for the previous attempt
      requestId = id
      request = { requestId: id, startedAt: Date.now() }
    },
    callId: () => tool?.toolCallId,
    observe(event: AgentEvent, capabilityId: string, aborted: boolean) {
      if (observed.has(event)) return
      observed.add(event)
      if (event.type === 'turn_start')
        options.onEvent?.({ kind: 'progress', taskId, phase: 'model' })
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        const { stopReason, usage } = event.message
        finishRequest(
          aborted || stopReason === 'aborted'
            ? 'cancelled'
            : stopReason === 'error'
              ? 'failed'
              : 'completed',
          usage
        )
      }
      if (event.type === 'tool_execution_start' && !tool)
        tool = { toolCallId: crypto.randomUUID(), startedAt: Date.now(), capabilityId }
      if (event.type === 'tool_execution_end') {
        const reason = aborted
          ? 'cancelled'
          : event.isError
            ? (event.result.details?.reason ?? refusal(event.result.content?.[0]?.text))
            : undefined
        finishTool(aborted ? 'cancelled' : event.isError ? 'failed' : 'completed', reason)
      }
    },
    async finish(status: UsageStatus) {
      finishRequest(status)
      finishTool(status, status === 'cancelled' ? 'cancelled' : 'failed')
      record({
        ...base,
        kind: 'task',
        eventId: `task:${taskId}`,
        startedAt,
        status,
        occurredAt: Date.now(),
      })
      options.onEvent?.({
        kind: 'progress',
        taskId,
        phase: status === 'cancelled' ? 'stopped' : status === 'completed' ? 'completed' : 'failed',
      })
      await Promise.all(pending)
    },
  }
}
