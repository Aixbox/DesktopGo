import assert from 'node:assert/strict'
import test from 'node:test'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'

import {
  AI_COMPATIBLE_PROTOCOLS,
  AI_PROVIDERS,
  DEFAULT_AI_CONFIG,
  changeAiBaseUrl,
  getAiModelOptions,
  getAiReasoningEfforts,
  isAiConfigReady,
  loadAiConfig,
  mergeAiModels,
  normalizeAiConfig,
  saveAiConfig,
  switchAiProvider,
} from './aiConfigStore.ts'
import { resolveModelProfile } from './aiModelProfile.ts'

test('one configuration keeps the whole model list across switches and normalizes IDs', () => {
  const names = Array.from({ length: 20 }, (_, index) => `model-${index}`)
  const fetched = mergeAiModels(DEFAULT_AI_CONFIG, [...names, ' ', ' model-3 '])
  assert.equal(fetched.model, names[0])
  assert.deepEqual(fetched.modelOptions, names)
  const selected = normalizeAiConfig({ ...DEFAULT_AI_CONFIG, ...fetched, model: ' model-17 ' })
  assert.equal(selected.model, 'model-17')
  assert.deepEqual(getAiModelOptions(selected), names)
  const manual = { ...selected, model: 'manual' }
  assert.deepEqual(getAiModelOptions(manual), ['manual', ...names])
  assert.equal(mergeAiModels(manual, ['another']).model, 'manual')
  assert.equal(mergeAiModels(manual, ['  ']), null)
  assert.deepEqual(manual.modelOptions, names)
})

test('normalizes the legacy OpenAI-compatible provider to canonical OpenAI', () => {
  const legacy = {
    ...DEFAULT_AI_CONFIG,
    provider: 'openai-compatible',
    compatibleProtocol: 'chat-completions',
  }

  const normalized = normalizeAiConfig(legacy)

  assert.equal(normalized.provider, 'openai')
  assert.equal(normalized.compatibleProtocol, 'chat-completions')
  assert.deepEqual(normalized, { ...legacy, provider: 'openai' })
})

test('keeps canonical providers and defaults invalid values', () => {
  assert.deepEqual(AI_PROVIDERS, ['openai', 'anthropic', 'deepseek'])
  assert.deepEqual(AI_COMPATIBLE_PROTOCOLS, ['responses', 'chat-completions'])

  const normalized = normalizeAiConfig({
    ...DEFAULT_AI_CONFIG,
    provider: 'unknown-provider',
    compatibleProtocol: 'invalid-protocol',
  })

  assert.equal(normalized.provider, DEFAULT_AI_CONFIG.provider)
  assert.equal(normalized.compatibleProtocol, DEFAULT_AI_CONFIG.compatibleProtocol)
})

test('provider changes clear credentials and scoped models, preserving a custom gateway', () => {
  const original = {
    ...DEFAULT_AI_CONFIG,
    baseUrl: 'https://api.openai.com/v1/',
    apiKey: 'offline-openai',
    enabled: true,
    modelOptions: ['gpt-4o-mini'],
    limits: { 'gpt-4o-mini': { maxTokens: 256 } },
    modelMetadata: { 'gpt-4o-mini': { contextWindow: 127000 } },
    customPrompt: '保留固定栏',
  }
  const deepSeek = switchAiProvider(original, 'deepseek')
  assert.deepEqual(normalizeAiConfig({ ...original, provider: 'deepseek' }), deepSeek)
  assert.equal(deepSeek.baseUrl, 'https://api.deepseek.com')
  assert.equal(deepSeek.model, 'deepseek-flash')
  assert.equal(deepSeek.compatibleProtocol, 'chat-completions')
  assert.equal(deepSeek.apiKey, '')
  assert.equal(deepSeek.enabled, false)
  assert.deepEqual(deepSeek.modelOptions, [])
  assert.deepEqual(deepSeek.modelMetadata, {})
  assert.deepEqual(deepSeek.limits, {})
  assert.equal(deepSeek.customPrompt, original.customPrompt)
  const configured = { ...deepSeek, apiKey: 'offline-deepseek', reasoningEffort: 'max' }
  assert.equal(switchAiProvider(configured, 'deepseek'), configured)
  for (const provider of ['openai', 'anthropic']) {
    const next = switchAiProvider(configured, provider)
    assert.equal(next.apiKey, '')
    assert.equal(next.model, '')
    assert.equal(next.reasoningEffort, 'none')
    assert.equal(next.compatibleProtocol, 'responses')
    assert.equal(
      next.baseUrl,
      provider === 'openai' ? DEFAULT_AI_CONFIG.baseUrl : 'https://api.anthropic.com'
    )
  }
  const baseUrl = 'https://gateway.example/api/v1'
  const custom = normalizeAiConfig({ ...original, provider: 'openai-compatible', baseUrl })
  assert.equal(switchAiProvider(custom, 'deepseek').baseUrl, baseUrl)
  assert.equal(switchAiProvider(custom, 'deepseek').apiKey, '')
  const messages = { ...custom, provider: 'anthropic', baseUrl: `${baseUrl}/messages` }
  const compatible = switchAiProvider(messages, 'deepseek')
  assert.equal(compatible.baseUrl, baseUrl)
  assert.equal(switchAiProvider(compatible, 'openai').compatibleProtocol, 'chat-completions')
  assert.equal(changeAiBaseUrl(custom, baseUrl + '/').apiKey, original.apiKey)
  assert.equal(changeAiBaseUrl(custom, 'https://other.example').apiKey, '')
})

test('DeepSeek reloads discovered limits and manual model IDs without inheriting Responses', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  let saved
  mockIPC((command, args) => {
    if (command === 'plugin:store|load') return 1
    if (command === 'plugin:store|set') saved = JSON.stringify(args.value)
    if (command === 'plugin:store|get') return [JSON.parse(saved), true]
  })
  const initial = normalizeAiConfig({
    provider: 'deepseek',
    compatibleProtocol: 'responses',
    apiKey: 'offline-test',
  })
  assert.equal(initial.baseUrl, 'https://api.deepseek.com')
  assert.equal(initial.model, 'deepseek-flash')
  assert.equal(initial.compatibleProtocol, 'chat-completions')
  assert.deepEqual(getAiReasoningEfforts(initial), ['none', 'low', 'high', 'max'])
  assert.equal(resolveModelProfile(initial).source, 'catalog')
  const discovered = mergeAiModels(initial, [
    { id: 'deepseek-v4-pro', context_window: 1048576, max_output_tokens: 393216 },
  ])
  assert.equal(discovered.model, 'deepseek-v4-pro')
  await saveAiConfig({ ...initial, ...discovered, reasoningEffort: 'low', enabled: true })
  const restored = await loadAiConfig()
  assert.equal(isAiConfigReady(restored), true)
  assert.equal(restored.reasoningEffort, 'high')
  assert.deepEqual(getAiReasoningEfforts(restored), ['none', 'high', 'max'])
  assert.equal(resolveModelProfile(restored).contextWindow, 1048576)
  assert.equal(resolveModelProfile(restored).maxTokens, 393216)
  const manual = await saveAiConfig({
    ...restored,
    baseUrl: 'https://gateway.example/v1',
    model: ' custom/ds ',
    reasoningEffort: 'max',
  })
  assert.deepEqual(await loadAiConfig(), manual)
  assert.deepEqual(manual.modelOptions, ['custom/ds', 'deepseek-v4-pro'])
  assert.equal(manual.model, 'custom/ds')
  assert.equal(manual.provider, 'deepseek')
  assert.equal(manual.reasoningEffort, 'max')
  assert.equal(resolveModelProfile(manual).source, 'estimate')
})
