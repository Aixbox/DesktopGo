import { OPENAI_MODELS } from '@earendil-works/pi-ai/providers/openai.models'
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models'
import { DEEPSEEK_MODELS } from '@earendil-works/pi-ai/providers/deepseek.models'
import type { Api, Model } from '@earendil-works/pi-ai'
import type { AiConfig } from './aiConfigStore'

export interface ModelLimits {
  contextWindow?: number
  maxTokens?: number
}

export function validLimit(value: unknown, minimum: number) {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= minimum &&
    value <= 10_000_000
    ? value
    : undefined
}

export function cleanLimits(input: unknown): Record<string, ModelLimits> {
  if (!input || typeof input !== 'object') return {}
  return Object.fromEntries(
    Object.entries(input).flatMap(([key, limits]) => {
      const contextWindow = validLimit(limits?.contextWindow, 1024)
      const maxTokens = validLimit(limits?.maxTokens, 16)
      return contextWindow || maxTokens ? [[key, { contextWindow, maxTokens }]] : []
    })
  )
}

export const DEFAULT_DEEPSEEK_MODEL = DEEPSEEK_MODELS['deepseek-flash']

export function aiConnectionOrigin(baseUrl: string) {
  try {
    const url = new URL(baseUrl)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin
  } catch {
    // A partially edited URL has no trusted origin yet.
  }
}

export function resolveAiTransport({
  provider,
  compatibleProtocol,
}: Pick<AiConfig, 'provider' | 'compatibleProtocol'>) {
  if (
    provider === 'anthropic' ||
    (provider === 'custom' && compatibleProtocol === 'anthropic-messages')
  )
    return { api: 'anthropic-messages', modelProvider: 'anthropic' } as const
  if (provider === 'deepseek')
    return { api: 'openai-completions', modelProvider: 'deepseek' } as const
  const api = compatibleProtocol === 'responses' ? 'openai-responses' : 'openai-completions'
  return { api, modelProvider: 'openai' } as const
}

// A pasted endpoint may belong to the previous protocol. A bare /messages can be a gateway prefix.
export function aiGatewayBaseUrl(baseUrl: string) {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  const prefix = trimmed.endsWith('/v1/messages')
    ? trimmed.slice(0, -'/messages'.length)
    : trimmed.replace(/\/(chat\/completions|responses)$/, '')
  return aiConnectionOrigin(prefix) ? prefix : trimmed
}

function lookup<A extends Api>(catalog: Record<string, Model<A>>, id: string) {
  if (Object.prototype.hasOwnProperty.call(catalog, id)) return catalog[id]
  const base = id.replace(/-\d{4}-?\d{2}-?\d{2}$/, '')
  return Object.prototype.hasOwnProperty.call(catalog, base) ? catalog[base] : undefined
}

const modelId = (model: string) => model.trim().split('/').pop() ?? ''

// Gateway aliases need DeepSeek's wire format even when their limits are unknown.
export function deepSeekModel(model: string) {
  return lookup(DEEPSEEK_MODELS, modelId(model)) ?? DEFAULT_DEEPSEEK_MODEL
}

function catalogModel(config: AiConfig): Model<Api> | undefined {
  const id = modelId(config.model)
  if (config.provider === 'deepseek') return lookup(DEEPSEEK_MODELS, id)
  if (resolveAiTransport(config).modelProvider === 'anthropic' || id.startsWith('claude-'))
    return lookup(ANTHROPIC_MODELS, id)
  return id.startsWith('deepseek-') ? lookup(DEEPSEEK_MODELS, id) : lookup(OPENAI_MODELS, id)
}

export function resolveModelProfile(config: AiConfig) {
  const catalog = catalogModel(config)
  const id = config.model.trim()
  const manual = config.limits?.[id]
  const reported = config.modelMetadata?.[id]
  const contextWindow =
    manual?.contextWindow ?? reported?.contextWindow ?? catalog?.contextWindow ?? 8192
  const maxTokens = Math.min(
    manual?.maxTokens ?? reported?.maxTokens ?? catalog?.maxTokens ?? 2048,
    Math.floor(contextWindow / 2)
  )
  const source = manual?.contextWindow
    ? 'manual'
    : reported?.contextWindow
      ? 'provider'
      : catalog
        ? 'catalog'
        : 'estimate'
  return { contextWindow, maxTokens, source, reasoning: catalog?.reasoning }
}
