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
    'react-dom': { flushSync: callback => callback() },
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
    '@/components/search/SearchResultsList': { SearchResultsList: 'list' },
    '@/lib/i18n': { useI18n: () => ({ t: label => label }) },
    '@/lib/search/useSearch': {
      useSearch: options => {
        assert.equal(options.fileDialog, true)
        return search
      },
    },
    '@/fileDialogSearchPolicy': policy,
  }
  runInNewContext(compiled, {
    exports,
    require: name => modules[name],
    navigator: { clipboard: { writeText: effects.copy } },
  })
  return exports.FileDialogSearch
}

function render(overrides, response = 'navigated', kind = 'save', opensUp = false, status = '') {
  const calls = []
  const copied = []
  let active = true
  const search = {
    keyword: 'report',
    resultKeyword: 'report',
    isKeywordCommitted: true,
    selectedIndex: 0,
    totalResults: 50,
    settings: { maxResultsPerPage: 10 },
    setVisibleRange: (start, end) => calls.push([start, end]),
    getItemAt: index => ({ path: 'C:/work/' + index, parent: 'C:/work', isFolder: false }),
    setSelectedIndex: index => calls.push(index),
    submitSearch: () => calls.push('submit'),
    ...overrides,
  }
  const session = { sessionId: 8, kind }
  const main = load(
    search,
    async (name, args) => {
      calls.push([name, args.sessionId, args.targetDirectory])
      return response
    },
    {
      copy: path => copied.push(path),
      react: {
        useState: initial => [
          initial === null ? session : initial === '' ? status : initial,
          () => {},
        ],
      },
    }
  )()
  const tree = main.type({ ...main.props, opensUp, isCurrent: () => active })
  const [input] = collect(tree, 'input')
  input.ref.current = { value: search.keyword }
  const key = (key, opts) => input.onKeyDown({ key, nativeEvent: {}, preventDefault() {}, ...opts })
  return {
    main: tree.props,
    header: collect(tree, 'header')[0],
    results: collect(tree, 'section')[0],
    list: collect(tree, 'list')[0],
    input,
    key,
    calls,
    copied,
    end: () => {
      active = false
    },
  }
}

test('the input anchors to the same edge through expansion, status changes and clearing', () => {
  for (const opensUp of [false, true]) {
    for (const keyword of ['', '   ', 'report']) {
      const { main, header, results, list } = render(
        { keyword },
        'navigated',
        'save',
        opensUp,
        '切换中'
      )
      assert.equal(main.className.includes('flex-col-reverse'), opensUp)
      assert.equal(main.children[0].type, 'header')
      assert.match(header.className, /shrink-0/)
      assert.doesNotMatch(header.className, /\bborder-[bt]\b/)
      if (!keyword.trim()) {
        assert.equal(results, undefined)
        continue
      }
      assert.match(results.className, opensUp ? /\bborder-b\b/ : /\bborder-t\b/)
      assert.doesNotMatch(results.className, /flex-col-reverse/)
      assert.equal(collect(results.children, 'p')[0].role, 'status')
      assert.equal(list.getItemAt(0).path, 'C:/work/0')
    }
  }
})

test('direction changes are scoped to the mounted form and never replace a session', async () => {
  let onEvent
  let session = null
  let direction = null
  const current = { current: null }
  const updates = []
  const renderSession = load({}, async () => ({ sessionId: 7, kind: 'open' }), {
    listen: async (_, handler) => {
      onEvent = payload => handler({ payload })
      return () => {}
    },
    react: {
      useEffect: effect => {
        if (!onEvent) effect()
      },
      useRef: () => current,
      useState: initial => {
        if (initial === null) return [session, next => (session = next)]
        return [
          direction,
          next => {
            direction = next
            updates.push(next.opensUp)
          },
        ]
      },
    },
  })
  renderSession()
  onEvent({ sessionId: 6, opensUp: true })
  await new Promise(resolve => setImmediate(resolve))
  const initial = renderSession()
  assert.equal(initial.props.session.sessionId, 7)
  for (const opensUp of [true, false, true]) {
    onEvent({ sessionId: 7, opensUp })
    const form = renderSession()
    assert.equal(form.key, initial.key)
    assert.equal(form.props.session, initial.props.session)
    assert.equal(form.props.opensUp, opensUp)
  }
  onEvent({ sessionId: 8, kind: 'folder' })
  onEvent({ sessionId: 7, opensUp: true })
  assert.equal(renderSession().props.opensUp, false)
  onEvent(null)
  onEvent({ sessionId: 8, opensUp: true })
  assert.equal(renderSession(), null)
  assert.deepEqual(updates, [true, false, true])
})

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
          useState: initial => [initial === null ? session : initial, () => {}],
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
  assert.equal(form.list, undefined)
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
    assert.equal(form.list, undefined)
    form.key('Enter')
    assert.deepEqual(form.calls, [])
  }
  const form = render()
  form.input.ref.current.value = 'changed before the next render'
  form.list.onActivate(form.list.getItemAt(0))
  assert.deepEqual(form.calls, [])
})

test('the list and keyboard reach later pages without activating missing results', () => {
  const form = render({ selectedIndex: -1 })
  assert.equal(form.list.totalResults, 50)
  assert.equal(form.list.pageSize, 10)
  form.list.onVisibleRangeChange(30, 40)
  form.key('ArrowUp')
  form.key('ArrowDown')
  assert.deepEqual(form.calls, [[30, 40], 49, 0])
  const last = render({ selectedIndex: 49 })
  last.key('ArrowDown')
  assert.deepEqual(last.calls, [0])
  for (const state of [{ selectedIndex: 50 }, { selectedIndex: 30, getItemAt: () => null }]) {
    const hidden = render(state)
    hidden.key('Enter')
    assert.deepEqual(hidden.calls, [])
  }
})

test('clicking a result keeps input focus without interfering with the scrollbar', () => {
  const { results } = render()
  const mouseDown = button => {
    let prevented = false
    results.onMouseDown({
      button: 0,
      target: { closest: selector => button && selector === 'button' },
      preventDefault: () => {
        prevented = true
      },
    })
    return prevented
  }
  assert.equal(mouseDown(true), true)
  assert.equal(mouseDown(false), false)
})

test('all dialog kinds can navigate to a later file parent or a folder itself', () => {
  for (const kind of ['folder', 'open', 'save']) {
    const form = render({ selectedIndex: 45 }, 'navigated', kind)
    assert.equal(form.list.openOnDoubleClick, false)
    form.list.onActivate(form.list.getItemAt(45))
    assert.deepEqual(form.calls, [['navigate_file_dialog_directory', 8, 'C:\\work']])
    const folder = render(
      {
        selectedIndex: 42,
        getItemAt: index => ({ path: 'C:/work/' + index, parent: 'C:/work', isFolder: true }),
      },
      'navigated',
      kind
    )
    folder.key('Enter')
    assert.deepEqual(folder.calls, [['navigate_file_dialog_directory', 8, 'C:\\work\\42']])
  }
})

test('click and Enter share one in-flight navigation and ignore replies for expired sessions', async () => {
  const form = render({}, 'copy-path')
  form.list.onActivate(form.list.getItemAt(0))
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
