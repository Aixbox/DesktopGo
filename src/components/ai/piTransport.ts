import { Channel, invoke } from '@tauri-apps/api/core'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { AiConfig } from '../../lib/aiConfigStore'
import { meteredFetch, sseUsage, type Sent } from './runtime/sseUsage'
import {
  aiGatewayBaseUrl,
  deepSeekModel,
  resolveAiTransport,
  resolveModelProfile,
} from '../../lib/aiModelProfile'

type Chunk =
  | { kind: 'head'; status: number; mime: string; headers?: Record<string, string> }
  | { kind: 'data'; bytes: number[] }
  | { kind: 'end' }

// Many compatible chat servers implement the original token limit and no OpenAI storage fields.
const CUSTOM_CHAT_COMPAT = {
  maxTokensField: 'max_tokens',
  supportsStore: false,
  supportsLongCacheRetention: false,
  promptCacheKeyMode: 'disabled',
} as const

function nativeFetch(config: AiConfig, api: Api, sent?: Sent): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const body = await request.text()
    const requestId = crypto.randomUUID()
    request.signal.throwIfAborted()
    const observe = sseUsage(api, sent?.(requestId))
    return new Promise<Response>((resolve, reject) => {
      const channel = new Channel<Chunk>()
      let cancelled = false
      let sse = false
      const cancel = () => {
        if (cancelled) return
        cancelled = true
        const error = new DOMException('Aborted', 'AbortError')
        stream.error(error)
        reject(error)
        void invoke('ai_cancel', { requestId }).catch(() => {})
      }
      request.signal.addEventListener('abort', cancel, { once: true })
      let stream: ReadableStreamDefaultController<Uint8Array>
      const bytes = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller
        },
        cancel,
      })
      channel.onmessage = chunk => {
        if (cancelled) return
        if (chunk.kind === 'head') {
          sse = chunk.mime.toLowerCase().includes('text/event-stream')
          const responseBody = [204, 205, 304].includes(chunk.status) ? null : bytes
          resolve(
            new Response(responseBody, {
              status: chunk.status,
              headers: { ...chunk.headers, 'content-type': chunk.mime },
            })
          )
        } else if (chunk.kind === 'data') {
          const bytes = Uint8Array.from(chunk.bytes)
          if (sse) observe?.(bytes)
          stream.enqueue(bytes)
        } else stream.close()
      }
      void invoke('pi_stream', {
        requestId,
        request: {
          api,
          body,
          apiKey: config.apiKey,
          baseUrl: config.baseUrl,
          anthropicBeta: request.headers.get('anthropic-beta'),
        },
        channel,
      })
        .catch(error => {
          cancelled = true
          const reason = new Error(String(error))
          stream.error(reason)
          reject(reason)
        })
        .finally(() => request.signal.removeEventListener('abort', cancel))
    })
  }
}

export function piConnection(config: AiConfig, transport?: typeof fetch) {
  const profile = resolveModelProfile(config)
  const deepSeek = config.provider === 'deepseek' ? deepSeekModel(config.model) : undefined
  const { api } = resolveAiTransport(config)
  const baseUrl = aiGatewayBaseUrl(config.baseUrl)
  const model: Model<Api> = {
    api,
    provider: deepSeek?.provider ?? 'desktopgo',
    id: config.model.trim(),
    name: config.model.trim(),
    // The Anthropic SDK appends the version itself, unlike the OpenAI clients.
    baseUrl: api === 'anthropic-messages' ? baseUrl.replace(/\/v1$/, '') : baseUrl,
    input: ['text'],
    reasoning: deepSeek?.reasoning ?? profile.reasoning ?? config.reasoningEffort !== 'none',
    thinkingLevelMap: deepSeek?.thinkingLevelMap,
    // Strict tool schemas are beta-only. DeepSeek manages prefix caching itself.
    compat: deepSeek
      ? {
          ...deepSeek.compat,
          supportsStrictMode: false,
          supportsLongCacheRetention: false,
          promptCacheKeyMode: 'disabled',
        }
      : config.provider === 'custom' && api === 'openai-completions'
        ? CUSTOM_CHAT_COMPAT
        : undefined,
    // Required by Pi's Model type. DesktopGo tracks token counts only.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: profile.contextWindow,
    maxTokens: profile.maxTokens,
  }
  const meteredStream =
    (sent?: Sent): StreamFn =>
    async (current, context, options) => {
      // Pi reserves 4096 tokens unconditionally. The application already budgets a
      // proportional margin and fits the complete request, including tool schemas.
      // Avoid a one-token completion on a 4K local model.
      const fitted =
        options?.maxTokens && current.contextWindow < 32768
          ? {
              ...current,
              contextWindow: 0,
              maxTokens: Math.min(current.maxTokens, options.maxTokens),
            }
          : current
      const settings = {
        ...options,
        maxRetries: 2,
        maxRetryDelayMs: 30000,
        cacheRetention: config.cacheRetention ?? 'short',
        apiKey: 'desktopgo-local',
        fetch: transport
          ? meteredFetch(transport, api, sent)
          : nativeFetch({ ...config, baseUrl }, api, sent),
      }
      if (api === 'anthropic-messages') {
        const { streamSimple } = await import('@earendil-works/pi-ai/api/anthropic-messages')
        return streamSimple({ ...fitted, api } as Model<typeof api>, context, settings)
      }
      if (api === 'openai-responses') {
        const { streamSimple } = await import('@earendil-works/pi-ai/api/openai-responses')
        return streamSimple({ ...fitted, api } as Model<typeof api>, context, settings)
      }
      const { streamSimple } = await import('@earendil-works/pi-ai/api/openai-completions')
      return streamSimple({ ...fitted, api } as Model<typeof api>, context, settings)
    }
  return { model, streamFn: meteredStream(), meteredStream }
}
