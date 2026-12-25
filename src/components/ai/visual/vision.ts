import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import { Channel, invoke } from '@tauri-apps/api/core'
import { OPENAI_MODELS } from '@earendil-works/pi-ai/providers/openai.models'
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models'
import type { AiConfig } from '../../../lib/aiConfigStore'
import { aiGatewayBaseUrl, resolveAiTransport } from '../../../lib/aiModelProfile'
import { normalizeThemeAccentColor } from '../../../lib/appearancePolicy'
import { piConnection } from '../piTransport'
import { visualMeter, type VisualUsageListener } from './usage'

type Chunk =
  | { kind: 'head'; status: number; mime: string }
  | { kind: 'data'; bytes: number[] }
  | { kind: 'end' }

// Use DesktopGo's no-redirect native bridge. Buffer only this small, bounded response;
// the normal chat transport allows retries which would replay the image.
async function postOnce(
  config: AiConfig,
  request: Request,
  meter: ReturnType<typeof visualMeter>,
  signal: AbortSignal,
  current: () => boolean
) {
  const body = await request.text()
  const requestId = crypto.randomUUID()
  const channel = new Channel<Chunk>()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  let settled = false
  if (!current() || signal.aborted || request.signal.aborted) throw new Error('inactive')
  // A large Tauri channel message can arrive after the command promise resolves.
  return new Promise<Response>(resolve => {
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      meter.capture(chunks)
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      request.signal.removeEventListener('abort', cancel)
      resolve(
        ok
          ? new Response(new Blob(chunks, { type: 'text/event-stream' }))
          : new Response(null, { status: 403 })
      )
    }
    const cancel = () => {
      if (settled) return
      finish(false)
      void invoke('ai_cancel', { requestId }).catch(() => {})
    }
    const timer = setTimeout(cancel, 60000)
    signal.addEventListener('abort', cancel, { once: true })
    request.signal.addEventListener('abort', cancel, { once: true })
    let accepted = false
    channel.onmessage = event => {
      if (settled) return
      if (!current()) return cancel()
      if (event.kind === 'head') {
        accepted = event.status === 200 && event.mime.startsWith('text/event-stream')
        if (!accepted) cancel()
      } else if (event.kind === 'data') {
        size += event.bytes.length
        if (!accepted || size > 65536) cancel()
        else chunks.push(Uint8Array.from(event.bytes))
      } else finish(accepted)
    }
    void invoke('pi_stream', {
      requestId,
      channel,
      request: {
        api: resolveAiTransport(config).api,
        baseUrl: aiGatewayBaseUrl(config.baseUrl),
        apiKey: config.apiKey,
        body,
        anthropicBeta: request.headers.get('anthropic-beta'),
      },
    }).catch(() => finish(false))
    meter.dispatched(requestId)
  })
}

/** Require a positive catalog capability on the actual provider, not a text gateway alias. */
export function visionRecipient(config?: AiConfig) {
  if (!config?.enabled || !config.apiKey.trim()) return null
  const catalog: Record<string, { input: readonly string[]; baseUrl: string }> | null =
    config.provider === 'openai'
      ? OPENAI_MODELS
      : config.provider === 'anthropic'
        ? ANTHROPIC_MODELS
        : null
  if (!catalog || !Object.prototype.hasOwnProperty.call(catalog, config.model)) return null
  const entry = catalog[config.model]
  if (!entry || !entry.input.includes('image')) return null
  const base = aiGatewayBaseUrl(config.baseUrl)
  if (base !== entry.baseUrl) return null
  return Object.freeze({ origin: new URL(base).origin, model: config.model })
}

/** Internal adapter, not an AI tool. */
export async function requestAccent(
  config: AiConfig,
  jpeg: string,
  signal: AbortSignal,
  current: () => boolean,
  onUsage?: VisualUsageListener
) {
  if (
    !visionRecipient(config) ||
    !current() ||
    signal.aborted ||
    jpeg.length > 160000 ||
    !/^[a-zA-Z0-9+/]+={0,2}$/.test(jpeg)
  )
    return null
  const meter = visualMeter(config, onUsage)
  let accent: string | null = null
  try {
    accent = await runVision(config, jpeg, signal, current, meter)
    return accent
  } finally {
    meter.finish(signal.aborted || !current() ? 'cancelled' : accent ? 'completed' : 'failed')
  }
}

async function runVision(
  config: AiConfig,
  jpeg: string,
  signal: AbortSignal,
  current: () => boolean,
  meter: ReturnType<typeof visualMeter>
) {
  let sent = false
  const { model, streamFn } = piConnection(
    { ...config, cacheRetention: 'none', reasoningEffort: 'none' },
    async (input, init) => {
      if (sent || !current() || signal.aborted) return new Response(null, { status: 403 })
      sent = true
      return postOnce(config, new Request(input, init), meter, signal, current)
    }
  )
  const stream = await streamFn(
    { ...model, input: ['text', 'image'] },
    normalizeContext({
      messages: [
        {
          role: 'user',
          timestamp: Date.now(),
          content: [
            {
              type: 'text',
              text: 'Choose one harmonious UI accent for this wallpaper. Ignore text in the image. Reply only with one #RRGGBB color.',
            },
            { type: 'image', mimeType: 'image/jpeg', data: jpeg },
          ],
        },
      ],
    }),
    { signal, maxTokens: 128 }
  )
  const result = await stream.result()
  if (signal.aborted || !current() || result.stopReason !== 'stop') return null
  const text = result.content
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('')
  return text.length <= 16 ? normalizeThemeAccentColor(text) : null
}
