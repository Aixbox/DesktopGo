import type { Api } from '@earendil-works/pi-ai'
import type { TokenCounts } from '../contracts'

export type Counters = Partial<TokenCounts>
export type Sent = (requestId: string) => ((reported: Counters) => void) | void

// One fixed-size byte buffer per active transport attempt. Discard an oversize
// frame through the next empty line; never treat its suffix as a new event.
const MAX_FRAME = 64 * 1024
export function sseUsage(api: Api, report: ReturnType<Sent>) {
  if (!report) return
  const anthropic = api === 'anthropic-messages'
  const counts: Counters = {}
  const frame = new Uint8Array(MAX_FRAME)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0
  let overflow = false
  let nonEmpty = false
  let cr = false
  function put(key: keyof TokenCounts, n: unknown) {
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) counts[key] = n
  }
  function parse() {
    try {
      const data = decoder
        .decode(frame.subarray(0, size))
        .split('\n')
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5))
        .join('\n')
      if (!data || data.trim() === '[DONE]') return
      const event = JSON.parse(data)
      const usage = anthropic
        ? (event.message?.usage ?? event.usage)
        : (event.response?.usage ?? event.usage ?? event.choices?.[0]?.usage)
      if (!usage || typeof usage !== 'object') return
      // Streaming updates are cumulative snapshots, not increments. An omitted
      // field leaves a previous number intact, including an explicit zero.
      if (anthropic) {
        put('inputTokens', usage.input_tokens)
        put('outputTokens', usage.output_tokens)
        put('cachedTokens', usage.cache_read_input_tokens)
        put('cacheWriteTokens', usage.cache_creation_input_tokens)
      } else {
        const details = usage.input_tokens_details ?? usage.prompt_tokens_details
        put('inputTokens', usage.input_tokens ?? usage.prompt_tokens)
        put('outputTokens', usage.output_tokens ?? usage.completion_tokens)
        put(
          'cachedTokens',
          details?.cached_tokens ?? usage.cached_tokens ?? usage.prompt_cache_hit_tokens
        )
        put('cacheWriteTokens', details?.cache_write_tokens ?? usage.cache_write_tokens)
      }
      const reported = { ...counts }
      if (anthropic && counts.inputTokens !== undefined) {
        const input =
          counts.inputTokens + (counts.cachedTokens ?? 0) + (counts.cacheWriteTokens ?? 0)
        if (Number.isSafeInteger(input)) reported.inputTokens = input
        else delete reported.inputTokens
      }
      if (report) report(reported)
    } catch {
      // Invalid UTF-8, non-JSON events and malformed frames are not telemetry.
    }
  }
  function append(byte: number) {
    if (size < MAX_FRAME) frame[size++] = byte
    else overflow = true
  }
  return (chunk: Uint8Array) => {
    for (const byte of chunk) {
      if (cr && byte === 10) {
        cr = false
        continue
      }
      cr = byte === 13
      if (!cr && byte !== 10) {
        nonEmpty = true
        append(byte)
      } else if (nonEmpty) {
        append(10)
        nonEmpty = false
      } else {
        if (size && !overflow) parse()
        frame.fill(0, 0, size)
        size = 0
        overflow = false
      }
    }
  }
}

/** The injectable HTTP adapter observes the same bytes as nativeFetch without
 * cloning/teeing the response (a second reader could queue an entire stream). */
export function meteredFetch(transport: typeof fetch, api: Api, sent?: Sent): typeof fetch {
  return async (input, init) => {
    init?.signal?.throwIfAborted()
    if (input instanceof Request) input.signal.throwIfAborted()
    const observe = sseUsage(api, sent?.(crypto.randomUUID()))
    const response = await transport(input, init)
    if (
      !observe ||
      !response.body ||
      !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
    )
      return response
    const stream = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          observe(chunk)
          controller.enqueue(chunk)
        },
      })
    )
    return new Response(stream, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  }
}
