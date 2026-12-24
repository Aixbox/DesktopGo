import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'
import * as aiConfigStore from '../../lib/aiConfigStore.ts'
import * as aiModelProfile from '../../lib/aiModelProfile.ts'
import { EN_AI_MESSAGES } from '../../lib/i18n/aiMessages.ts'

const { DEFAULT_AI_CONFIG, switchAiProvider } = aiConfigStore

function load(file, dependencies) {
  const exports = {}
  const modules = {
    'react/jsx-runtime': jsx,
    '@/lib/i18n': { translate: text => text },
    '@/lib/aiConfigStore': aiConfigStore,
    '@/lib/aiModelProfile': aiModelProfile,
    ...dependencies,
  }
  const { outputText } = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  })
  runInNewContext(outputText, { exports, AbortController, require: name => modules[name] })
  return exports
}

test('the provider selector exposes custom endpoints and only offers Messages in custom mode', () => {
  let config = DEFAULT_AI_CONFIG
  const { AiSettingsPanel } = load('./AiSettingsPanel.tsx', {
    react: {
      useState: initial =>
        initial === DEFAULT_AI_CONFIG ? [config, update => (config = update(config))] : [false],
      useEffect: () => {},
    },
    '@/lib/i18n': { useI18n: () => {}, translate: text => EN_AI_MESSAGES[text] ?? text },
    '@/components/ui/toast': { useToast: () => ({}) },
    '@/components/ui/setting-components': { SettingCard: 'section' },
    '@/components/ui/input': { Input: 'input' },
    '@/components/ui/select': { Select: 'select' },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/inputStyles': {},
    '@/components/settings/IconCategoryManager': { IconCategoryManager: 'categories' },
    './CliInstallCard': { CliInstallCard: 'cli' },
    './AiModelField': { AiModelField: 'models' },
    './AiModelLimits': { AiModelLimits: 'limits' },
    './useAiModelDiscovery': { useAiModelDiscovery: () => ({}) },
    '../../lib/aiModelProfile': aiModelProfile,
    '../ai/agentPrompt': { agentSystemPrompt: () => '' },
    'lucide-react': { ShieldCheck: 'shield' },
  })
  function control(id, node = AiSettingsPanel()) {
    if (!node?.props) return
    if (node.props.id === id) return node.props
    for (const child of [node.props.children].flat()) {
      const result = child && control(id, child)
      if (result) return result
    }
  }
  const providers = control('ai-provider-select')
  assert.equal(providers.options.find(option => option.value === 'custom').label, 'Custom provider')
  assert.equal(control('ai-protocol-select').options.length, 2)
  providers.onValueChange('custom')
  assert.equal(control('ai-base-url').value, '')
  assert.equal(control('ai-base-url').placeholder, 'https://api.example.com/v1')
  const protocols = control('ai-protocol-select')
  assert.equal(protocols.value, 'chat-completions')
  assert.deepEqual(
    protocols.options.map(option => option.label),
    ['OpenAI Chat Completions', 'OpenAI Responses', 'Anthropic Messages']
  )
  protocols.onValueChange('anthropic-messages')
  assert.equal(control('ai-protocol-select').value, 'anthropic-messages')
  assert.equal(control('ai-base-url').placeholder, 'https://api.example.com')
})

test('fetch models uses the current connection only and ignores superseded or failed requests', async () => {
  let cleanup
  const changed = []
  const requests = []
  const pending = {}
  let status
  let dependencies
  let source
  let activeSource
  const { useAiModelDiscovery } = load('./useAiModelDiscovery.ts', {
    react: {
      useMemo: (build, inputs) => {
        if (!dependencies || inputs.some((input, index) => input !== dependencies[index])) {
          dependencies = inputs
          source = build()
        }
        return source
      },
      useState: () => [status, next => (status = next)],
      useRef: () => pending,
      useEffect: (effect, [next]) => {
        if (next === activeSource) return
        cleanup?.()
        activeSource = next
        cleanup = effect()
      },
    },
    '@tauri-apps/api/core': {
      invoke: (command, input) => {
        assert.equal(command, 'list_ai_models')
        return new Promise((resolve, reject) => requests.push({ input, resolve, reject }))
      },
    },
  })
  const connect = overrides =>
    useAiModelDiscovery({ ...DEFAULT_AI_CONFIG, ...overrides }, next => changed.push(next))
  await connect({}).fetchModels()
  assert.equal(requests.length, 0)
  const old = connect({ apiKey: 'test' }).fetchModels()
  const active = connect({
    provider: 'anthropic',
    baseUrl: ' https://test.invalid ',
    apiKey: 'mock',
  })
  const next = active.fetchModels()
  assert.equal(requests[1].input.baseUrl, 'https://test.invalid')
  assert.equal(requests[1].input.provider, 'anthropic')
  requests[1].resolve(['first', 'second'])
  await next
  requests[0].resolve(['old'])
  await old
  assert.deepEqual(changed, [{ model: 'first', modelOptions: ['first', 'second'] }])
  const failed = active.fetchModels()
  requests[2].reject(new Error('offline'))
  await failed
  assert.match(status.message, /无法获取模型/)
  const empty = active.fetchModels()
  requests[3].resolve([])
  await empty
  assert.match(status.message, /没有返回模型/)
  assert.equal(changed.length, 1)
  const deepSeek = switchAiProvider(DEFAULT_AI_CONFIG, 'deepseek')
  const discovery = connect({ ...deepSeek, apiKey: ' offline-test ' }).fetchModels()
  assert.deepEqual(
    { ...requests[4].input },
    {
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'offline-test',
    }
  )
  requests[4].resolve([{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }])
  await discovery
  assert.equal(changed[1].model, 'deepseek-flash')
  assert.deepEqual(changed[1].modelOptions, ['deepseek-flash', 'deepseek-v4-pro'])
  const custom = {
    ...switchAiProvider(deepSeek, 'custom'),
    baseUrl: 'https://gateway.example/api/v1/chat/completions/',
    apiKey: 'mock',
  }
  await connect({ ...custom, baseUrl: '' }).fetchModels()
  assert.equal(requests.length, 5)
  const chat = connect(custom).fetchModels()
  const responses = connect({ ...custom, compatibleProtocol: 'responses' }).fetchModels()
  const messages = connect({ ...custom, compatibleProtocol: 'anthropic-messages' }).fetchModels()
  assert.deepEqual(
    requests.slice(5).map(({ input }) => input.provider),
    ['openai', 'openai', 'anthropic']
  )
  for (const { input } of requests.slice(5))
    assert.equal(input.baseUrl, 'https://gateway.example/api/v1')
  requests[7].resolve(['active-model'])
  requests[5].resolve(['stale-model'])
  requests[6].reject(new Error('stale error'))
  await Promise.all([chat, responses, messages])
  assert.deepEqual(changed.slice(2), [{ model: 'active-model', modelOptions: ['active-model'] }])
  assert.match(status.message, /已获取/)
  cleanup()
})

test('the shared model list filters large catalogs and switches to the exact selected ID', () => {
  let query = ''
  const { AiModelList } = load('../ai/AiModelList.tsx', {
    react: { useState: () => [query, next => (query = next)] },
    'lucide-react': { Check: 'check', X: 'remove' },
    '../ui/input': { Input: 'input' },
  })
  const models = Array.from({ length: 15 }, (_, index) => `Chat-${index}`)
  let current = models[0]
  const render = () => AiModelList({ models, current, onSelect: id => (current = id) })
  render().props.children[0].props.onChange({ target: { value: 'chat-14' } })
  const visible = () => render().props.children[1].props.children[0]
  assert.equal(visible().length, 1)
  visible()[0].props.children[0].props.onClick()
  assert.equal(current, 'Chat-14')
  assert.equal(visible()[0].props.children[0].props['aria-pressed'], true)
})

test('manual models can be added, selected and removed without losing the rest of the list', () => {
  const { AiModelField } = load('./AiModelField.tsx', {
    'lucide-react': { ListRestart: 'fetch', Loader2: 'loading', Plus: 'plus' },
    '../ui/input': { Input: 'input' },
    '../ui/button': { Button: 'button' },
    '../ai/AiModelList': { AiModelList: 'list' },
  })
  let config = { model: 'alpha', modelOptions: ['alpha', 'beta'] }
  const render = () => AiModelField({ config, onChange: next => (config = next) }).props.children
  const controls = () => render()[1].props.children
  const list = () => render()[3].props.children.props
  assert.equal(controls()[1].props.disabled, true)
  controls()[0].props.onChange({ target: { value: ' manual ' } })
  controls()[1].props.onClick()
  assert.deepEqual([...config.modelOptions], ['manual', 'alpha', 'beta'])
  list().onSelect('beta')
  assert.equal(config.model, 'beta')
  list().onRemove('beta')
  assert.equal(config.model, 'manual')
  assert.deepEqual([...config.modelOptions], ['manual', 'alpha'])
})
