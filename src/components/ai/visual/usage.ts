import type { AiConfig } from '../../../lib/aiConfigStore'

const fields = ['inputTokens', 'outputTokens', 'cachedTokens', 'cacheWriteTokens'] as const
type Field = (typeof fields)[number]
type Counts = Partial<Record<Field, number>>

/** The host supplies anonymous taskId, sessionRef and taskType before forwarding to W07. */
export type VisualUsageEvent = {
  kind: 'model'
  eventId: string
  requestId: string
  startedAt: number
  occurredAt: number
  provider: string
  model: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  reported: Counts
  missing: readonly Field[]
}
export type VisualUsageListener = (event: VisualUsageEvent) => void | Promise<void>

// Pi fills absent usage fields with zero. Read only the provider's numeric counters from
// the bounded SSE buffer, including complete frames received before a cancellation.
export function reportedUsage(chunks: Uint8Array[], anthropic: boolean): Counts {
  const counts: Counts = {}
  const put = (field: Field, n: unknown) => {
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) counts[field] = n
  }
  const decoder = new TextDecoder()
  const stream =
    chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode()
  for (const frame of stream.split(/\r?\n\r?\n/)) {
    const data = frame
      .split(/\r?\n/)
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5))
      .join('\n')
    if (!data || data.trim() === '[DONE]') continue
    try {
      const event = JSON.parse(data)
      const usage = anthropic
        ? (event.message?.usage ?? event.usage)
        : (event.response?.usage ?? event.usage ?? event.choices?.[0]?.usage)
      if (!usage) continue
      // Streaming snapshots are cumulative. Do not sum repeated fields.
      if (anthropic) {
        put('inputTokens', usage.input_tokens)
        put('outputTokens', usage.output_tokens)
        put('cachedTokens', usage.cache_read_input_tokens)
        put('cacheWriteTokens', usage.cache_creation_input_tokens)
      } else {
        const details = usage.input_tokens_details ?? usage.prompt_tokens_details
        put('inputTokens', usage.input_tokens ?? usage.prompt_tokens)
        put('outputTokens', usage.output_tokens ?? usage.completion_tokens)
        put('cachedTokens', details?.cached_tokens ?? usage.cached_tokens)
        put('cacheWriteTokens', details?.cache_write_tokens)
      }
    } catch {
      /* Ignore malformed or interrupted frames without logging their contents. */
    }
  }
  // OpenAI includes cache in input already. Anthropic reports separate categories.
  if (anthropic && counts.inputTokens !== undefined) {
    const input = counts.inputTokens + (counts.cachedTokens ?? 0) + (counts.cacheWriteTokens ?? 0)
    if (Number.isSafeInteger(input)) counts.inputTokens = input
    else delete counts.inputTokens
  }
  return counts
}

export function visualMeter({ provider, model }: AiConfig, listener?: VisualUsageListener) {
  let start: { requestId: string; startedAt: number } | undefined
  let counts: Counts = {}
  function emit(status: VisualUsageEvent['status'], reported: Counts) {
    if (!start || !listener) return
    const event: VisualUsageEvent = {
      ...start,
      kind: 'model',
      provider,
      model,
      status,
      eventId: `${start.requestId}:${status}`,
      occurredAt: Date.now(),
      reported,
      missing: fields.filter(key => reported[key] === undefined),
    }
    try {
      void Promise.resolve(listener(event)).catch(() => {})
    } catch {
      /* Telemetry must never affect delivery, cause a retry or expose an error. */
    }
  }
  return {
    dispatched(requestId: string) {
      start = { requestId, startedAt: Date.now() }
      emit('running', {})
    },
    capture(chunks: Uint8Array[]) {
      if (listener) counts = reportedUsage(chunks, provider === 'anthropic')
    },
    finish(status: Exclude<VisualUsageEvent['status'], 'running'>) {
      emit(status, counts)
      start = undefined
    },
  }
}
