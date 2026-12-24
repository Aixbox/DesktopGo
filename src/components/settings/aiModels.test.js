import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'
import { DEFAULT_AI_CONFIG, mergeAiModels, switchAiProvider } from '../../lib/aiConfigStore.ts'

function load(file, dependencies) {
  const exports = {}
  const modules = {
    'react/jsx-runtime': jsx,
    '@/lib/i18n': { translate: text => text },
    '@/lib/aiConfigStore': { mergeAiModels },
    ...dependencies,
  }
  const { outputText } = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  })
  runInNewContext(outputText, { exports, AbortController, require: name => modules[name] })
  return exports
}

test('fetch models uses the current connection only and ignores superseded or failed requests', async () => {
  let cleanup
  const changed = []
  const requests = []
  const pending = {}
  let status
  const { useAiModelDiscovery } = load('./useAiModelDiscovery.ts', {
    react: {
      useMemo: build => build(),
      useState: () => [status, next => (status = next)],
      useRef: () => pending,
      useEffect: effect => (cleanup = effect()),
    },
    '@tauri-apps/api/core': {
      invoke: (command, input) => {
        assert.equal(command, 'list_ai_models')
        return new Promise((resolve, reject) => requests.push({ input, resolve, reject }))
      },
    },
  })
  const connect = overrides => {
    cleanup?.()
    return useAiModelDiscovery({ ...DEFAULT_AI_CONFIG, ...overrides }, next => changed.push(next))
  }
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
