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

function catalogModel(config: AiConfig): Model<Api> | undefined {
  const id = config.model.trim().split('/').pop() ?? ''
  const catalog: Record<string, Model<Api>> = config.provider === 'anthropic' ||
  id.startsWith('claude-')
    ? ANTHROPIC_MODELS
    : id.startsWith('deepseek-')
      ? DEEPSEEK_MODELS
      : OPENAI_MODELS
  const exact = Object.prototype.hasOwnProperty.call(catalog, id) ? catalog[id] : undefined
  const base = id.replace(/-\d{4}-?\d{2}-?\d{2}$/, '')
  return exact ?? (Object.prototype.hasOwnProperty.call(catalog, base) ? catalog[base] : undefined)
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
