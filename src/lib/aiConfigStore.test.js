import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AI_COMPATIBLE_PROTOCOLS,
  AI_PROVIDERS,
  DEFAULT_AI_CONFIG,
  getAiModelOptions,
  mergeAiModels,
  normalizeAiConfig,
} from './aiConfigStore.ts'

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
  assert.deepEqual(AI_PROVIDERS, ['openai', 'anthropic'])
  assert.deepEqual(AI_COMPATIBLE_PROTOCOLS, ['responses', 'chat-completions'])

  const normalized = normalizeAiConfig({
    ...DEFAULT_AI_CONFIG,
    provider: 'unknown-provider',
    compatibleProtocol: 'invalid-protocol',
  })

  assert.equal(normalized.provider, DEFAULT_AI_CONFIG.provider)
  assert.equal(normalized.compatibleProtocol, DEFAULT_AI_CONFIG.compatibleProtocol)
})
