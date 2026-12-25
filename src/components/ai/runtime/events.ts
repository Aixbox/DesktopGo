import type { AgentEvent } from '@earendil-works/pi-agent-core'
import type { Clarification, Refusal, UsageEvent, UsageStatus } from '../contracts'
import type { Counters } from './sseUsage'

export type RuntimeEvent = { taskId: string } & (
  | {
      kind: 'queue'
      id: string
      state: 'queued' | 'started' | 'cancelled' | 'steered'
      usageTaskId?: string
    }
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
  const base = { taskId, sessionRef, taskType: options.taskType ?? 'chat' }
  let startedAt = Date.now()
  let started = false
  let finished = false
  let request: { requestId: string; startedAt: number; reported: Counters } | undefined
  let requestId: string | null = null
  let tool: { toolCallId: string; startedAt: number; capabilityId: string } | undefined
  const pending = new Set<Promise<unknown>>()
  const observed = new WeakSet<AgentEvent>()
  function record(event: UsageEvent) {
    if (!options.onUsage) return
    const delivery = Promise.resolve()
      .then(() => options.onUsage?.(event))
      .catch(() => undefined)
    pending.add(delivery)
    void delivery.then(() => pending.delete(delivery))
  }
  function task(status: UsageStatus) {
    record({
      ...base,
      kind: 'task',
      eventId: `task:${base.taskId}:${status}`,
      startedAt,
      status,
      occurredAt: Date.now(),
    })
  }
  function start() {
    if (started) return
    started = true
    task('running')
  }
  function modelEvent(status: UsageStatus) {
    if (!request) return
    const { reported } = request
    record({
      ...base,
      ...request,
      kind: 'model',
      eventId: `model:${request.requestId}:${status}`,
      status,
      occurredAt: Date.now(),
      provider,
      model,
      missing: fields.filter(key => reported[key] === undefined),
    })
    if (status !== 'running') request = undefined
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
    start,
    // Pi emits message_start only for dequeued instructions. Keep the trusted
    // authorization context and W08 routing key independent of the usage ID.
    startFollowUp() {
      task('completed')
      base.taskId = crypto.randomUUID()
      base.taskType = 'follow-up'
      startedAt = Date.now()
      requestId = null
      task('running')
      return base.taskId
    },
    sent(id: string) {
      start()
      modelEvent('failed') // transport retry; no final assistant message for the previous attempt
      requestId = id
      request = { requestId: id, startedAt: Date.now(), reported: {} }
      modelEvent('running')
      // Never use Pi's zero-filled AssistantMessage.usage as provider evidence.
      return (reported: Counters) => {
        if (request?.requestId === id) request.reported = { ...reported }
      }
    },
    callId: () => tool?.toolCallId,
    observe(event: AgentEvent, capabilityId: string, aborted: boolean) {
      if (finished || observed.has(event)) return
      observed.add(event)
      if (event.type === 'turn_start')
        options.onEvent?.({ kind: 'progress', taskId, phase: 'model' })
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        const { stopReason } = event.message
        modelEvent(
          aborted || stopReason === 'aborted'
            ? 'cancelled'
            : stopReason === 'error'
              ? 'failed'
              : 'completed'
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
      if (finished) return
      finished = true
      modelEvent(status)
      finishTool(status, status === 'cancelled' ? 'cancelled' : 'failed')
      task(status)
      options.onEvent?.({
        kind: 'progress',
        taskId,
        phase: status === 'cancelled' ? 'stopped' : status === 'completed' ? 'completed' : 'failed',
      })
      await Promise.all(pending)
    },
  }
}
