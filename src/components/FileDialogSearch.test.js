import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'
import * as policy from '../fileDialogSearchPolicy.ts'

const compiled = ts.transpileModule(
  readFileSync(new URL('./FileDialogSearch.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
  }
).outputText

function collect(node, type) {
  if (Array.isArray(node)) return node.flatMap(child => collect(child, type))
  if (!node?.props) return []
  if (typeof node.type === 'function') return collect(node.type(node.props), type)
  return [...(node.type === type ? [node.props] : []), ...collect(node.props.children, type)]
}

function load(search, invoke, effects = {}) {
  const exports = {}
  const modules = {
    'react/jsx-runtime': jsx,
    react: {
      useRef: current => ({ current }),
      useState: initial => [initial, () => {}],
      useEffect() {},
      ...effects.react,
    },
    '@tauri-apps/api/core': { invoke },
    '@tauri-apps/api/event': { listen: effects.listen },
    'lucide-react': { Search: 'icon' },
    '@/components/ui/input': { Input: 'input' },
    '@/components/search/SearchResultRow': { SearchResultRow: 'row' },
    '@/components/search/useVisibleSearchIcons': { useVisibleSearchIcons: () => () => '' },
    '@/lib/i18n': { useI18n: () => ({ t: label => label }) },
    '@/lib/search/useSearch': { useSearch: () => search },
    '@/fileDialogSearchPolicy': policy,
  }
  runInNewContext(compiled, {
    exports,
    require: name => modules[name],
    navigator: { clipboard: { writeText: effects.copy } },
  })
  return exports.FileDialogSearch
}

function render(overrides, response = 'navigated') {
  const calls = []
  const copied = []
  let active = true
  const search = {
    keyword: 'report',
    resultKeyword: 'report',
    isKeywordCommitted: true,
    selectedIndex: 0,
    totalResults: 50,
    getItemAt: index => ({ path: 'C:/work/' + index, parent: 'C:/work', isFolder: false }),
    setSelectedIndex: index => calls.push(index),
    submitSearch: () => calls.push('submit'),
    ...overrides,
  }
  const session = { sessionId: 8, kind: 'save' }
  const main = load(
    search,
    async (name, args) => {
      calls.push([name, args.sessionId, args.targetDirectory])
      return response
    },
    {
      copy: path => copied.push(path),
      react: { useState: initial => [initial ?? session, () => {}] },
    }
  )()
  const tree = main.type({ ...main.props, isCurrent: () => active })
  const [input] = collect(tree, 'input')
  input.ref.current = { value: search.keyword }
  const key = (key, opts) => input.onKeyDown({ key, nativeEvent: {}, preventDefault() {}, ...opts })
  return {
    rows: collect(tree, 'row'),
    input,
    key,
    calls,
    copied,
    end: () => {
      active = false
    },
  }
}

test('a mounted form reports its initial size for the current session without taking focus', () => {
  for (const keyword of ['', 'report']) {
    const effects = []
    const calls = []
    const session = { sessionId: 42, kind: 'open' }
    const renderSession = load(
      { keyword, selectedIndex: -1 },
      async (command, args) => calls.push([command, args.sessionId, args.expanded]),
      {
        react: {
          useState: initial => [initial ?? session, () => {}],
          useEffect: effect => effects.push(effect),
        },
      }
    )
    const form = renderSession()
    effects.length = 0
    const [input] = collect(form, 'input')
    assert.ok(!input.autoFocus)
    input.ref.current = { value: keyword }
    assert.deepEqual(calls, [])
    for (const effect of effects) effect()
    assert.deepEqual(calls, [['set_file_dialog_search_expanded', 42, Boolean(keyword)]])
  }
})

test('manual Enter submits once and IME or repeated Enter never activates a result', () => {
  const form = render({ isKeywordCommitted: false })
  assert.equal(form.rows.length, 0)
  form.key('Enter', { nativeEvent: { isComposing: true } })
  form.key('Enter', { keyCode: 229 })
  form.key('Enter', { repeat: true })
  form.key('Enter')
  assert.deepEqual(form.calls, ['submit'])
})

test('pending, stale and failed searches expose no actionable rows', () => {
  for (const state of [
    { searchPending: true },
    { loading: true },
    { resultKeyword: 'old' },
    { error: 'busy' },
  ]) {
    const form = render(state)
    assert.equal(form.rows.length, 0)
    form.key('Enter')
    assert.deepEqual(form.calls, [])
  }
  const form = render()
  form.input.ref.current.value = 'changed before the next render'
  form.rows[0].onActivate(form.rows[0].item)
  assert.deepEqual(form.calls, [])
})

test('arrow keys stay inside rendered rows and Enter cannot activate an invisible row', () => {
  const form = render({ selectedIndex: -1 })
  assert.equal(form.rows.length, 24)
  form.key('ArrowUp')
  form.key('ArrowDown')
  assert.deepEqual(form.calls, [23, 0])
  const last = render({ selectedIndex: 23 })
  last.key('ArrowDown')
  assert.deepEqual(last.calls, [0])
  const hidden = render({ selectedIndex: 24 })
  hidden.key('Enter')
  assert.deepEqual(hidden.calls, [])
})

test('click and Enter share one in-flight navigation and ignore replies for expired sessions', async () => {
  const form = render({}, 'copy-path')
  form.rows[0].onActivate(form.rows[0].item)
  form.key('Enter')
  form.end()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(form.calls, [['navigate_file_dialog_directory', 8, 'C:\\work']])
  assert.deepEqual(form.copied, [])
  const fallback = render({}, 'copy-path')
  fallback.key('Enter')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(fallback.copied, ['C:\\work'])
})

test('a late initial session read cannot replace a newer event or reopen a closed dialog', async () => {
  let onEvent
  let finishRead
  const updates = []
  const read = new Promise(resolve => {
    finishRead = resolve
  })
  const renderSession = load({}, () => read, {
    listen: async (_, handler) => {
      onEvent = handler
      return () => {}
    },
    react: {
      useEffect: effect => effect(),
      useState: () => [null, value => updates.push(value)],
    },
  })
  renderSession()
  await Promise.resolve()
  const next = { sessionId: 2, kind: 'open' }
  onEvent({ payload: next })
  onEvent({ payload: null })
  finishRead({ sessionId: 1, kind: 'save' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(updates, [next, null])
})
