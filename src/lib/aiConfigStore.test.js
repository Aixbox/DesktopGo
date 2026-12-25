import assert from 'node:assert/strict'
import test from 'node:test'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'

import {
  AI_COMPATIBLE_PROTOCOLS,
  AI_PROVIDERS,
  DEFAULT_AI_CONFIG,
  changeAiBaseUrl,
  changeAiProtocol,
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
import { registerModelUpdateCapabilities } from '../components/ai/product/modelUpdate/service.ts'
import { createCapabilityRegistry, success } from '../components/ai/contracts/index.ts'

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
  assert.deepEqual(AI_PROVIDERS, ['openai', 'anthropic', 'deepseek', 'custom'])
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

test('custom connections start without preset credentials, model IDs, URLs or reasoning modes', () => {
  for (const provider of ['openai', 'anthropic', 'deepseek']) {
    const preset = normalizeAiConfig({
      provider,
      apiKey: 'mock',
      enabled: true,
      reasoningEffort: 'max',
    })
    const custom = switchAiProvider(preset, 'custom')
    assert.deepEqual(custom, normalizeAiConfig({ provider: 'custom' }))
    assert.equal(custom.baseUrl, '')
    assert.equal(custom.model, '')
    assert.equal(custom.compatibleProtocol, 'chat-completions')
    assert.equal(custom.apiKey, '')
    assert.equal(isAiConfigReady(custom), false)
    assert.deepEqual(getAiReasoningEfforts(custom), ['none', 'low', 'medium', 'high'])
  }
  const gateway = normalizeAiConfig({
    provider: 'openai-compatible',
    baseUrl: 'https://gateway.example/api/v1/responses',
    model: 'gateway/model',
    apiKey: 'mock',
  })
  assert.equal(gateway.provider, 'openai')
  assert.equal(gateway.apiKey, 'mock')
  const custom = switchAiProvider(gateway, 'custom')
  assert.equal(custom.baseUrl, 'https://gateway.example/api/v1')
  assert.equal(custom.apiKey, '')
  const configured = { ...custom, model: 'manual', apiKey: 'mock', enabled: true }
  const other = changeAiBaseUrl(configured, 'https://other.example/v1')
  assert.equal(other.apiKey, '')
  assert.equal(other.enabled, false)
  const openai = switchAiProvider(changeAiProtocol(configured, 'anthropic-messages'), 'openai')
  assert.equal(openai.compatibleProtocol, 'responses')
  assert.equal(openai.baseUrl, DEFAULT_AI_CONFIG.baseUrl)
  assert.equal(openai.apiKey, '')
  assert.equal(openai.enabled, false)
})

function mockConfigStore(t) {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  let saved
  const state = { readsFail: false, failNextSave: false, writes: 0, beforeSave: null }
  mockIPC(async (command, args) => {
    if (command === 'plugin:store|load') return 1
    if (command === 'plugin:store|set') {
      state.writes++
      saved = JSON.stringify(args.value)
    }
    if (command === 'plugin:store|save') {
      await state.beforeSave?.()
      if (state.failNextSave) {
        state.failNextSave = false
        throw new Error('save failed')
      }
    }
    if (command === 'plugin:store|get') {
      if (state.readsFail) throw new Error('read failed')
      return saved ? [JSON.parse(saved), true] : [null, false]
    }
  })
  return state
}

test('read failures never authorize a default draft and ordinary saves compensate in the lock', async t => {
  const state = mockConfigStore(t)
  state.readsFail = true
  const fallback = await loadAiConfig()
  await assert.rejects(saveAiConfig(DEFAULT_AI_CONFIG), /read failed/)
  state.readsFail = false
  await assert.rejects(saveAiConfig({ ...fallback, model: 'stale' }), /reload/)
  assert.equal(state.writes, 0)
  const first = await saveAiConfig({ ...DEFAULT_AI_CONFIG, model: 'first' })
  state.failNextSave = true
  await assert.rejects(saveAiConfig({ ...first, model: 'second' }), /save failed/)
  assert.deepEqual(await loadAiConfig(), first)
  assert.equal(state.writes, 3)
})

test('two legacy editors cannot overwrite a newer saved draft', async t => {
  mockConfigStore(t)
  const a = await loadAiConfig(),
    b = await loadAiConfig()
  await saveAiConfig({ ...a, model: 'winner' })
  await assert.rejects(saveAiConfig({ ...b, model: 'stale' }), /reload/)
  assert.equal((await loadAiConfig()).model, 'winner')
})

function registerSwitch() {
  const scope = {
    operations: ['product.models', 'product.switchModel'],
    allowedIds: ['desktopgo.model'],
    protectedIds: [],
  }
  const authority = {
    now: () => 1,
    current: () => success({ scope, callerId: 'ui', version: 1, expiresAt: 100 }),
    consume: () => success(null),
  }
  const registry = createCapabilityRegistry(authority)
  const service = registerModelUpdateCapabilities(registry, authority)
  const context = {
    scope,
    callerId: 'ui',
    mode: 'collaborate',
    source: 'chat',
    authorizationVersion: 1,
    baseline: 'a',
    sessionId: 's',
    taskId: 't',
  }
  const request = { context, callId: 'r', confirmation: null, signal: new AbortController().signal }
  return async () => {
    const models = await registry.execute({ id: 'product.models', version: 1, args: {} }, request)
    const args = { snapshot: models.value.snapshot, target: 'second' }
    const diff = service.preview('switch', args, context).value
    const confirmation = {
      planId: 'p',
      revision: 1,
      risk: diff.risk,
      diffIds: [diff.id],
      targetIds: diff.targetIds,
    }
    return () =>
      registry.execute(
        { id: 'product.switchModel', version: 1, args },
        { ...request, confirmation }
      )
  }
}

for (const fail of [false, true])
  test(`A9 and ordinary saves share one lock during ${fail ? 'compensation' : 'commit'}`, async t => {
    const state = mockConfigStore(t)
    if (fail) {
      // Exercise the WebView path as well as the single-realm fallback.
      const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks')
      let tail = Promise.resolve()
      const names = []
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: {
          request(name, run) {
            names.push(name)
            const pending = tail.then(run)
            tail = pending.catch(() => {})
            return pending
          },
        },
      })
      t.after(() => {
        if (descriptor) Object.defineProperty(navigator, 'locks', descriptor)
        else delete navigator.locks
        assert.deepEqual(names, Array(3).fill('desktopgo-ai-config'))
      })
    }
    const initial = await saveAiConfig({
      ...DEFAULT_AI_CONFIG,
      model: 'first',
      modelOptions: ['first', 'second'],
      apiKey: 'synthetic',
      customPrompt: 'local',
      enabled: true,
    })
    const change = await registerSwitch()()
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers()
    state.beforeSave = async () => {
      entered.resolve()
      await release.promise
    }
    state.failNextSave = fail
    const switching = change()
    await entered.promise
    const saving = saveAiConfig({ ...initial, customPrompt: 'edited' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(state.writes, 2)
    release.resolve()
    const outcome = await switching
    if (fail) {
      assert.equal(outcome.partial.state, 'restored')
      await saving
      assert.deepEqual(await loadAiConfig(), { ...initial, customPrompt: 'edited' })
    } else {
      assert.equal(outcome.value.current.id, 'second')
      await assert.rejects(saving, /reload/)
      assert.deepEqual(await loadAiConfig(), { ...initial, model: 'second' })
    }
  })

test('A9 rejects an intervening edit or strict read failure without writing', async t => {
  const state = mockConfigStore(t)
  const initial = await saveAiConfig({
    ...DEFAULT_AI_CONFIG,
    model: 'first',
    modelOptions: ['first', 'second'],
    apiKey: 'synthetic',
    enabled: true,
  })
  const prepare = registerSwitch()
  const change = await prepare()
  await saveAiConfig({ ...initial, customPrompt: 'updated' })
  assert.equal((await change()).reason, 'conflict')
  const other = await prepare()
  state.readsFail = true
  assert.equal((await other()).reason, 'failed')
  assert.equal(state.writes, 2)
})

test('custom protocols reload discovered and manual models and reset incompatible metadata', async t => {
  mockConfigStore(t)
  const initial = normalizeAiConfig({
    provider: 'custom',
    baseUrl: 'https://gateway.example/v1',
    apiKey: 'mock',
  })
  const discovered = mergeAiModels(initial, [{ id: 'gateway/a', context_window: 65536 }])
  await saveAiConfig({
    ...initial,
    ...discovered,
    limits: { 'gateway/a': { maxTokens: 4096 } },
    enabled: true,
  })
  const chat = await loadAiConfig()
  assert.equal(chat.provider, 'custom')
  assert.equal(chat.compatibleProtocol, 'chat-completions')
  assert.equal(isAiConfigReady(chat), true)
  assert.equal(resolveModelProfile(chat).contextWindow, 65536)
  const responses = changeAiProtocol(chat, 'responses')
  const savedResponses = await saveAiConfig(responses)
  assert.deepEqual(await loadAiConfig(), { ...chat, compatibleProtocol: 'responses' })
  const messages = changeAiProtocol(savedResponses, 'anthropic-messages')
  assert.equal(messages.model, '')
  assert.deepEqual(messages.modelOptions, [])
  assert.deepEqual(messages.limits, {})
  assert.deepEqual(messages.modelMetadata, {})
  assert.equal(messages.apiKey, 'mock')
  await saveAiConfig({ ...messages, model: ' org/manual ', enabled: true })
  const restored = await loadAiConfig()
  assert.equal(restored.provider, 'custom')
  assert.equal(restored.compatibleProtocol, 'anthropic-messages')
  assert.equal(restored.baseUrl, initial.baseUrl)
  assert.deepEqual(restored.modelOptions, ['org/manual'])
  assert.equal(restored.model, 'org/manual')
})

test('DeepSeek reloads discovered limits and manual model IDs without inheriting Responses', async t => {
  mockConfigStore(t)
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
