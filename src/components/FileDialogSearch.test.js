import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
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
    '@tauri-apps/api/event': {
      listen: effects.listen ?? (async () => () => {}),
      TauriEvent: { WINDOW_BLUR: 'tauri://blur' },
    },
    '@tauri-apps/plugin-opener': { revealItemInDir: effects.reveal },
    'lucide-react': { Search: 'icon', Copy: 'icon', FolderOpen: 'icon', X: 'icon' },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/input': { Input: 'input' },
    '@/components/ui/menu': {
      Menu: 'menu',
      MenuAnchor: 'anchor',
      MenuContent: 'content',
      MenuItem: 'item',
    },
    '@/components/search/SearchResultsList': { SearchResultsList: 'list' },
    '@/components/search/useStableSearchEvent': { useStableSearchEvent: handler => handler },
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
    window: effects.window ?? new EventTarget(),
    document: effects.document ?? new EventTarget(),
    DOMRect: class {
      constructor(x, y) {
        this.x = x
        this.y = y
      }
    },
  })
  return exports.FileDialogSearch
}

function render(
  overrides,
  { response = 'navigated', kind = 'save', opensUp = false, status = '', copy, reveal } = {}
) {
  const calls = []
  const copied = []
  const revealed = []
  const layouts = []
  const listeners = {}
  const effects = []
  const events = {
    addEventListener: (name, handler) => (listeners[name] = handler),
    removeEventListener: name => delete listeners[name],
  }
  const state = []
  let slot = 0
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
    clear: () => {
      search.keyword = ''
      search.resultKeyword = ''
      search.totalResults = 0
    },
    setKeyword: value => (search.keyword = value),
    ...overrides,
  }
  const session = { sessionId: 8, kind }
  const main = load(
    search,
    async (name, args) => {
      if (name === 'set_file_dialog_search_expanded') return layouts.push(args.expanded)
      calls.push([name, args.sessionId, args.targetDirectory])
      return response
    },
    {
      copy: copy ?? (path => copied.push(path)),
      reveal: reveal ?? (path => revealed.push(path)),
      window: events,
      document: events,
      listen: async (name, handler, { target }) => {
        assert.equal(target.label, 'file-dialog-search')
        events.addEventListener(name, handler)
        return () => events.removeEventListener(name)
      },
      react: {
        useRef: current => (state[slot++] ??= { current }),
        useEffect(effect, deps) {
          const index = slot++
          if (!state[index] || deps.some((value, i) => value !== state[index][i]))
            effects.push(effect)
          state[index] = deps
        },
        useState(initial) {
          if (initial === null) return [session, () => {}]
          const index = slot++
          if (!(index in state)) state[index] = initial === '' ? status : initial
          return [state[index], next => (state[index] = next)]
        },
      },
    }
  )()
  state.length = 0
  // Evaluate each component just once so repeated queries see the same hook state.
  function resolve(node) {
    if (Array.isArray(node)) return node.map(resolve)
    if (!node?.props) return node
    if (typeof node.type === 'function') return resolve(node.type(node.props))
    return { ...node, props: { ...node.props, children: resolve(node.props.children) } }
  }
  const field = {
    focus: () => (field.focused = true),
    blur: () => (field.focused = false),
  }
  const form = {
    calls,
    copied,
    revealed,
    listeners,
    layouts,
    key(key, opts) {
      form.input.onKeyDown({ key, nativeEvent: {}, preventDefault() {}, ...opts })
    },
    refresh() {
      slot = 0
      effects.length = 0
      const tree = resolve(main.type({ ...main.props, opensUp, isCurrent: () => active }))
      state.length = slot
      form.main = tree.props
      form.header = collect(tree, 'header')[0]
      form.results = collect(tree, 'section')[0]
      form.list = collect(tree, 'list')[0]
      form.clear = collect(tree, 'button')[0]
      form.input = collect(tree, 'input')[0]
      form.input.ref.current = field
      field.value = search.keyword
      form.items = collect(tree, 'item')
      form.popup = collect(tree, 'content')[0]
      for (const effect of effects) effect()
      return form
    },
    rightClick(index, row = { isConnected: true }) {
      form.list.onContextMenu(
        { clientX: 100, clientY: 30, currentTarget: row },
        form.list.getItemAt(index)
      )
      return form.refresh()
    },
    end: () => {
      active = false
    },
  }
  form.refresh().input.onFocus()
  return form.refresh()
}

test('the input anchors to the same edge through expansion, status changes and clearing', () => {
  for (const opensUp of [false, true]) {
    for (const keyword of ['', '   ', 'report']) {
      const { main, header, results, list } = render({ keyword }, { opensUp, status: '切换中' })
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
    assert.deepEqual(calls, [['set_file_dialog_search_expanded', 42, false]])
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

test('rows and overlay scrollbars keep input focus, while a blank click can dismiss', () => {
  const { results, input } = render()
  const mouseDown = control => {
    let prevented = false
    results.onMouseDown({
      button: 0,
      target: { closest: selector => selector.includes(control) },
      preventDefault: () => {
        prevented = true
      },
    })
    return prevented
  }
  assert.equal(mouseDown('section button'), true)
  assert.equal(mouseDown('[data-orientation]'), true)
  assert.equal(input.ref.current.focused, true)
  assert.equal(mouseDown('blank'), false)
})

test('clear resets the form, keeps input focus and invalidates a pending navigation reply', async () => {
  for (const opensUp of [false, true]) {
    const form = render({}, { response: 'copy-path', opensUp, status: '切换中' })
    assert.match(form.header.className, /h-\[44px\]/)
    assert.equal(collect(form.header.children, 'span').length, 0)
    assert.equal(form.clear['aria-label'], '清空搜索')
    assert.equal(form.clear.disabled, false)
    form.key('Enter')
    form.clear.onClick()
    await settle()
    form.refresh()
    assert.equal(form.clear.disabled, true)
    assert.equal(form.input.value, '')
    assert.equal(form.input.ref.current.focused, true)
    assert.equal(form.results, undefined)
    assert.equal(form.layouts.at(-1), false)
    assert.deepEqual(form.copied, [])
    form.input.onChange({ target: { value: 'new' } })
    form.refresh()
    assert.equal(form.list, undefined)
    assert.equal(
      collect(form.results.children, 'p').some(p => p.role === 'status'),
      false
    )
  }
})

test('native, WebView and blank clicks dismiss the menu and results until explicit input focus', () => {
  for (const event of ['blur', 'tauri://blur', 'pointerdown']) {
    const form = render().rightClick(20)
    assert.equal(form.items.length, 2)
    form.listeners[event]({ target: { closest: () => null } })
    form.refresh()
    assert.equal(form.input.ref.current.focused, false)
    assert.equal(form.input.value, 'report')
    assert.equal(form.results, undefined)
    assert.equal(form.popup, undefined)
    assert.equal(form.layouts.at(-1), false)
    assert.equal(form.listeners.focus, undefined)
    form.input.onFocus()
    form.refresh()
    assert.equal(form.list.totalResults, 50)
    assert.equal(form.popup, undefined)
    assert.equal(form.list.waitForViewport, true)
    assert.deepEqual(form.layouts, [false, true, false, true])
  }
})

test('focus transfers to the menu, buttons and scrollbar stay inside the search', () => {
  const form = render()
  for (const selector of [
    'header button',
    'section button',
    '[data-orientation]',
    '[data-dialog-result-menu]',
  ]) {
    const target = { closest: controls => controls.includes(selector) }
    form.listeners.pointerdown({ target })
    form.main.onBlur({ relatedTarget: target })
    assert.ok(form.refresh().list)
  }
  form.main.onBlur({ relatedTarget: null })
  assert.equal(form.refresh().list, undefined)
})

test('the two actions use the clicked file or folder path, independent of selection and navigation', () => {
  for (const isFolder of [false, true]) {
    const form = render({
      getItemAt: index => ({ path: 'C:/work/项目 ' + index, parent: 'C:/work', isFolder }),
    })
    form.rightClick(45)
    assert.deepEqual(
      form.items.map(item => item.children[1]),
      ['打开所在文件夹', '复制路径']
    )
    form.items[0].onSelect()
    form.rightClick(39)
    form.items[1].onSelect()
    assert.deepEqual(form.revealed, ['C:/work/项目 45'])
    assert.deepEqual(form.copied, ['C:/work/项目 39'])
    assert.deepEqual(form.calls, [])
    form.input.ref.current.focused = false
    form.popup.onEscapeKeyDown()
    assert.equal(form.input.ref.current.focused, true)
    let prevented = false
    form.popup.onCloseAutoFocus({ preventDefault: () => (prevented = true) })
    assert.equal(prevented, true)
  }
})

test('unmounted virtual rows, stale keywords and expired sessions cannot run menu actions', () => {
  for (const invalidate of ['row', 'query', 'session']) {
    const row = { isConnected: true }
    const form = render().rightClick(30, row)
    if (invalidate === 'row') row.isConnected = false
    if (invalidate === 'query') form.input.ref.current.value = 'different'
    if (invalidate === 'session') form.end()
    for (const item of form.items) item.onSelect()
    assert.deepEqual(form.revealed, [])
    assert.deepEqual(form.copied, [])
    assert.deepEqual(form.calls, [])
  }
  const empty = render({ getItemAt: () => ({ path: '  ' }) })
  assert.equal(empty.rightClick(0).popup, undefined)
})

test('action failures report a status only for the current query', async () => {
  const fail = async () => {
    throw new Error('unavailable')
  }
  const form = render({}, { copy: fail, reveal: fail })
  for (const [index, label] of ['打开所在文件夹失败', '复制路径失败'].entries()) {
    form.rightClick(8).items[index].onSelect()
    await settle()
    const status = collect(form.refresh().results.children, 'p').find(p => p.role === 'status')
    assert.equal(status.children, label)
  }
  form.rightClick(8).items[1].onSelect()
  form.input.onChange({ target: { value: 'next' } })
  await settle()
  assert.equal(
    collect(form.refresh().results.children, 'p').some(p => p.role === 'status'),
    false
  )
  assert.equal(form.popup, undefined)
})

test('all dialog kinds can navigate to a later file parent or a folder itself', () => {
  for (const kind of ['folder', 'open', 'save']) {
    const form = render({ selectedIndex: 45 }, { kind })
    assert.equal(form.list.openOnDoubleClick, false)
    form.list.onActivate(form.list.getItemAt(45))
    assert.deepEqual(form.calls, [['navigate_file_dialog_directory', 8, 'C:\\work']])
    const folder = render(
      {
        selectedIndex: 42,
        getItemAt: index => ({ path: 'C:/work/' + index, parent: 'C:/work', isFolder: true }),
      },
      { kind }
    )
    folder.key('Enter')
    assert.deepEqual(folder.calls, [['navigate_file_dialog_directory', 8, 'C:\\work\\42']])
  }
})

test('click and Enter share one in-flight navigation and ignore replies for expired sessions', async () => {
  const form = render({}, { response: 'copy-path' })
  form.list.onActivate(form.list.getItemAt(0))
  form.key('Enter')
  form.end()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(form.calls, [['navigate_file_dialog_directory', 8, 'C:\\work']])
  assert.deepEqual(form.copied, [])
  const fallback = render({}, { response: 'copy-path' })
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
