import { Channel, invoke } from '@tauri-apps/api/core'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { AiConfig } from '../../lib/aiConfigStore'
import { deepSeekModel, resolveModelProfile } from '../../lib/aiModelProfile'

type Chunk =
  | { kind: 'head'; status: number; mime: string; headers?: Record<string, string> }
  | { kind: 'data'; bytes: number[] }
  | { kind: 'end' }

function nativeFetch(config: AiConfig, api: Api): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const body = await request.text()
    const requestId = crypto.randomUUID()
    request.signal.throwIfAborted()
    return new Promise<Response>((resolve, reject) => {
      const channel = new Channel<Chunk>()
      let cancelled = false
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
          const responseBody = [204, 205, 304].includes(chunk.status) ? null : bytes
          resolve(
            new Response(responseBody, {
              status: chunk.status,
              headers: { ...chunk.headers, 'content-type': chunk.mime },
            })
          )
        } else if (chunk.kind === 'data') stream.enqueue(Uint8Array.from(chunk.bytes))
        else stream.close()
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
  const api =
    config.provider === 'anthropic'
      ? 'anthropic-messages'
      : !deepSeek && config.compatibleProtocol === 'responses'
        ? 'openai-responses'
        : 'openai-completions'
  const model: Model<Api> = {
    api,
    provider: deepSeek?.provider ?? 'desktopgo',
    id: config.model.trim(),
    name: config.model.trim(),
    baseUrl: config.baseUrl.trim().replace(/\/(chat\/completions|responses|v1\/messages)\/?$/, ''),
    input: ['text'],
    reasoning: deepSeek?.reasoning ?? profile.reasoning ?? config.reasoningEffort !== 'none',
    thinkingLevelMap: deepSeek?.thinkingLevelMap,
    // Strict tool schemas are beta-only. DeepSeek manages prefix caching itself.
    compat: deepSeek && {
      ...deepSeek.compat,
      supportsStrictMode: false,
      supportsLongCacheRetention: false,
      promptCacheKeyMode: 'disabled',
    },
    // Required by Pi's Model type. DesktopGo tracks token counts only.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: profile.contextWindow,
    maxTokens: profile.maxTokens,
  }
  const streamFn: StreamFn = async (current, context, options) => {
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
      fetch: transport ?? nativeFetch(config, api),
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
  return { model, streamFn }
}
