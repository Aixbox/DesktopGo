import { LazyStore } from '@tauri-apps/plugin-store'
import {
  aiConnectionOrigin,
  aiGatewayBaseUrl,
  cleanLimits,
  DEFAULT_DEEPSEEK_MODEL,
  deepSeekModel,
  resolveAiTransport,
  type ModelLimits,
} from './aiModelProfile'
import { storePath } from './storePath'

const KEY = 'aiConfig'
const store = new LazyStore(storePath('aiConfig.json'))

const PRESETS = ['openai', 'anthropic', 'deepseek'] as const
export const AI_PROVIDERS = [...PRESETS, 'custom'] as const
export type AiProvider = (typeof AI_PROVIDERS)[number]

type LegacyAiProvider = 'openai-compatible'

const DEFAULT_BASE_URLS: Record<AiProvider, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  deepseek: DEFAULT_DEEPSEEK_MODEL.baseUrl,
  custom: '',
}

export const getDefaultAiBaseUrl = (provider: AiProvider) => DEFAULT_BASE_URLS[provider]

const officialProviders = new Map(
  PRESETS.map(provider => [aiConnectionOrigin(getDefaultAiBaseUrl(provider)), provider])
)

export const AI_COMPATIBLE_PROTOCOLS = ['responses', 'chat-completions'] as const
export const AI_CUSTOM_PROTOCOLS = ['chat-completions', 'responses', 'anthropic-messages'] as const
export type AiCompatibleProtocol = (typeof AI_CUSTOM_PROTOCOLS)[number]

const STANDARD_EFFORTS = ['none', 'low', 'medium', 'high'] as const
const DEEPSEEK_EFFORTS = ['none', 'low', 'high', 'max'] as const
export type AiReasoningEffort = (typeof STANDARD_EFFORTS | typeof DEEPSEEK_EFFORTS)[number]

export const AI_EFFORT_LABELS: Record<AiReasoningEffort, string> = {
  none: '不启用',
  low: '低',
  medium: '中',
  high: '高',
  max: '最高',
}

export interface AiConfig {
  provider: AiProvider
  baseUrl: string
  apiKey: string
  model: string
  customPrompt: string
  compatibleProtocol: AiCompatibleProtocol
  reasoningEffort: AiReasoningEffort
  enabled: boolean
  modelOptions: string[]
  limits: Record<string, ModelLimits>
  modelMetadata: Record<string, ModelLimits>
  cacheRetention: 'none' | 'short' | 'long'
}

export const DEFAULT_AI_CONFIG: AiConfig = {
  provider: 'openai',
  baseUrl: getDefaultAiBaseUrl('openai'),
  apiKey: '',
  model: 'gpt-4o-mini',
  customPrompt: '',
  compatibleProtocol: 'responses',
  reasoningEffort: 'none',
  enabled: false,
  modelOptions: [],
  limits: {},
  modelMetadata: {},
  cacheRetention: 'short',
}

const asString = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value : fallback

const asBoolean = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : fallback

const asOption = <T extends string>(value: unknown, options: readonly T[], fallback: T): T =>
  typeof value === 'string' && options.includes(value as T) ? (value as T) : fallback

function normalizeProtocol(provider: AiProvider, protocol?: unknown): AiCompatibleProtocol {
  if (provider === 'deepseek') return 'chat-completions'
  if (provider === 'custom') return asOption(protocol, AI_CUSTOM_PROTOCOLS, 'chat-completions')
  return asOption(protocol, AI_COMPATIBLE_PROTOCOLS, DEFAULT_AI_CONFIG.compatibleProtocol)
}

function defaultModelId(provider: AiProvider) {
  if (provider === 'custom') return ''
  return provider === 'deepseek' ? DEFAULT_DEEPSEEK_MODEL.id : DEFAULT_AI_CONFIG.model
}

export function getAiReasoningEfforts(
  config: Pick<AiConfig, 'provider' | 'model'> | null
): readonly AiReasoningEffort[] {
  if (config?.provider !== 'deepseek') return STANDARD_EFFORTS
  const { thinkingLevelMap } = deepSeekModel(config.model)
  return DEEPSEEK_EFFORTS.filter(level => level === 'none' || thinkingLevelMap?.[level] != null)
}

function resolveEffort(
  config: Pick<AiConfig, 'provider' | 'model'>,
  requested: unknown
): AiReasoningEffort {
  // Pi promotes unavailable low/medium levels to high. Reflect that in both selectors.
  const fallback =
    config.provider === 'deepseek' && (requested === 'low' || requested === 'medium')
      ? 'high'
      : 'none'
  return asOption(requested, getAiReasoningEfforts(config), fallback)
}

export function withAiReasoning(config: AiConfig): AiConfig {
  return { ...config, reasoningEffort: resolveEffort(config, config.reasoningEffort) }
}

export function changeAiBaseUrl(current: AiConfig, baseUrl: string): AiConfig {
  const origin = aiConnectionOrigin(baseUrl)
  const sameOrigin = origin && origin === aiConnectionOrigin(current.baseUrl)
  return {
    ...current,
    baseUrl,
    apiKey: sameOrigin ? current.apiKey : '',
    enabled: Boolean(sameOrigin && current.enabled),
    modelOptions: [],
    modelMetadata: {},
    limits: {},
  }
}

export function switchAiProvider(current: AiConfig, provider: AiProvider): AiConfig {
  if (provider === current.provider) return current
  const origin = aiConnectionOrigin(current.baseUrl)
  const gateway = current.provider !== 'custom' && origin && !officialProviders.has(origin)
  const baseUrl = gateway ? aiGatewayBaseUrl(current.baseUrl) : getDefaultAiBaseUrl(provider)
  const resetProtocol =
    provider === 'custom' ||
    current.provider === 'custom' ||
    (current.provider === 'deepseek' && !gateway)
  return withAiReasoning({
    ...changeAiBaseUrl(current, baseUrl),
    provider,
    apiKey: '',
    enabled: false,
    model: provider === 'deepseek' ? DEFAULT_DEEPSEEK_MODEL.id : '',
    compatibleProtocol: normalizeProtocol(
      provider,
      resetProtocol ? undefined : current.compatibleProtocol
    ),
  })
}

export function changeAiProtocol(current: AiConfig, protocol: AiCompatibleProtocol): AiConfig {
  const compatibleProtocol = normalizeProtocol(current.provider, protocol)
  const next = { ...current, compatibleProtocol }
  // Chat Completions and Responses share a model catalog; Messages uses a different one.
  if (resolveAiTransport(current).modelProvider === resolveAiTransport(next).modelProvider)
    return next
  return { ...next, model: '', modelOptions: [], limits: {}, modelMetadata: {}, enabled: false }
}

const asModelOptions = (value: unknown): string[] => {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const model = item.trim()
    if (model) seen.add(model)
  }
  return [...seen]
}

export function normalizeAiConfig(raw: unknown): AiConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_AI_CONFIG }
  }
  const source = raw as Record<string, unknown>
  const rawProvider = source.provider as AiProvider | LegacyAiProvider | undefined
  const provider =
    rawProvider === 'openai-compatible'
      ? 'openai'
      : asOption(rawProvider, AI_PROVIDERS, DEFAULT_AI_CONFIG.provider)
  const deepSeek = provider === 'deepseek'
  const baseUrl = asString(source.baseUrl, getDefaultAiBaseUrl(provider))
  const model = asString(source.model, defaultModelId(provider)).trim()
  const config: AiConfig = {
    provider,
    baseUrl,
    apiKey: asString(source.apiKey, DEFAULT_AI_CONFIG.apiKey),
    model,
    customPrompt: asString(source.customPrompt, DEFAULT_AI_CONFIG.customPrompt),
    compatibleProtocol: normalizeProtocol(provider, source.compatibleProtocol),
    reasoningEffort: resolveEffort({ provider, model }, source.reasoningEffort),
    enabled: asBoolean(source.enabled, DEFAULT_AI_CONFIG.enabled),
    modelOptions: asModelOptions(source.modelOptions),
    limits: cleanLimits(source.limits),
    modelMetadata: cleanLimits(source.modelMetadata),
    cacheRetention: asOption(source.cacheRetention, ['none', 'short', 'long'], 'short'),
  }
  // A partially updated provider must not forward an old key to the new host.
  const official = officialProviders.get(aiConnectionOrigin(baseUrl))
  if (deepSeek && official && official !== provider)
    return switchAiProvider({ ...config, provider: official }, provider)
  return config
}

// UI drafts use object spread. An enumerable symbol survives those edits but is
// absent from JSON, normalized values and IPC. No secrets in the marker itself.
const origin = Symbol('aiConfigOrigin')
const originals = new WeakMap<object, string>()
type Draft = AiConfig & { [origin]?: object }
function draft(config: AiConfig, readable = true): Draft {
  const marker = {}
  if (readable) originals.set(marker, JSON.stringify(config))
  return { ...config, [origin]: marker }
}

async function readStrict(): Promise<AiConfig> {
  const raw = await store.get<unknown>(KEY)
  if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw)))
    throw new Error('Invalid AI configuration')
  return normalizeAiConfig(raw)
}

export async function loadAiConfig(): Promise<AiConfig> {
  try {
    return draft(await readStrict())
  } catch {
    // Keep the existing read-only fallback, but never persist a draft based on it.
    return draft(DEFAULT_AI_CONFIG, false)
  }
}

export interface AiConfigWriter {
  load(): Promise<AiConfig>
  save(config: AiConfig): Promise<void>
}
let queue = Promise.resolve()
/** Trusted store users only. Do not call saveAiConfig inside this callback. */
export function withAiConfigWrite<T>(work: (writer: AiConfigWriter) => Promise<T>): Promise<T> {
  const run = async () => {
    let open = true
    try {
      return await work({
        load: readStrict,
        async save(config) {
          if (!open) throw new Error('Expired AI configuration write')
          await store.set(KEY, normalizeAiConfig(config))
          await store.save()
        },
      })
    } finally {
      open = false
    }
  }
  if (globalThis.navigator?.locks) return navigator.locks.request('desktopgo-ai-config', run)
  // A per-realm queue is safe only in a headless, single-realm host.
  if (typeof document !== 'undefined')
    return Promise.reject(new Error('AI configuration lock unavailable'))
  const pending = queue.then(run)
  queue = pending.then(
    () => {},
    () => {}
  )
  return pending
}

export async function saveAiConfig(config: unknown): Promise<AiConfig> {
  const marker = (config as Draft | null)?.[origin]
  const normalized = normalizeAiConfig(config)
  normalized.modelOptions = getAiModelOptions(normalized)
  return withAiConfigWrite(async writer => {
    const current = await writer.load()
    // Unversioned input remains valid for initial setup, not blind replacement.
    const expected = marker ? originals.get(marker) : JSON.stringify(normalizeAiConfig(undefined))
    if (JSON.stringify(current) !== expected) throw new Error('AI configuration changed; reload')
    try {
      await writer.save(normalized)
      const actual = await writer.load()
      if (JSON.stringify(actual) !== JSON.stringify(normalized))
        throw new Error('AI configuration changed')
      return draft(actual)
    } catch (error) {
      if (JSON.stringify(await writer.load()) === JSON.stringify(normalized)) {
        await writer.save(current)
        if (JSON.stringify(await writer.load()) !== expected)
          throw new Error('Check AI configuration')
      }
      throw error
    }
  })
}

export function getAiModelOptions(config: AiConfig): string[] {
  const model = config.model.trim()
  if (!model || config.modelOptions.includes(model)) return config.modelOptions
  return [model, ...config.modelOptions]
}

export interface DiscoveredModel {
  id: string
  context_window?: number
  max_output_tokens?: number
}

export function mergeAiModels(config: AiConfig, fetched: Array<string | DiscoveredModel>) {
  const models = asModelOptions(fetched.map(row => (typeof row === 'string' ? row : row.id)))
  if (!models.length) return null
  const current = config.model.trim()
  const defaultModel = defaultModelId(config.provider)
  const keepCurrent =
    current &&
    (current !== defaultModel || config.modelOptions.length > 0 || models.includes(current))
  const model = keepCurrent ? current : models[0]
  const selection = {
    model,
    modelOptions: asModelOptions([model, ...config.modelOptions, ...models]),
  }
  if (fetched.every(row => typeof row === 'string')) return selection
  const metadata = Object.fromEntries(
    fetched.flatMap(row =>
      typeof row === 'string'
        ? []
        : [[row.id, { contextWindow: row.context_window, maxTokens: row.max_output_tokens }]]
    )
  )
  return { ...selection, modelMetadata: cleanLimits(metadata) }
}

export function watchAiConfig(update: (config: AiConfig) => void) {
  return store.onKeyChange(KEY, value => update(draft(normalizeAiConfig(value))))
}

/**
 * 判断当前配置是否足以发起请求（基础地址 + 模型 + 密钥齐全）。
 */
export function isAiConfigReady(config: AiConfig): boolean {
  return (
    config.baseUrl.trim().length > 0 &&
    config.model.trim().length > 0 &&
    config.apiKey.trim().length > 0
  )
}
