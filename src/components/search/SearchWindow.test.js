import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'
import * as navigation from './searchNavigation.ts'

function load(file, modules, globals = {}) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const exports = {}
  runInNewContext(outputText, {
    ...globals,
    exports,
    require: name => (name === 'react/jsx-runtime' ? jsx : modules[name]),
  })
  return exports
}

function find(node, type) {
  if (Array.isArray(node)) return node.map(child => find(child, type)).find(Boolean)
  if (!node?.props) return
  if (node.type === type) return node.props
  if (typeof node.type === 'function') return find(node.type(node.props), type)
  return find(node.props.children, type)
}

test('the search route loads its own page and the default route still mounts Launchpad', async () => {
  const location = { search: '?page=search' }
  const modules = {
    react: { useEffect() {}, lazy: loader => ({ loader }), Suspense: 'suspense' },
    './components/Launchpad': { Launchpad: 'launchpad' },
    './components/search/SearchWindow': { default: 'standalone' },
    './components/ui/toast': { ToastProvider: 'toast' },
    './components/ui/app-error-boundary': { AppErrorBoundary: 'boundary' },
    './lib/i18n/I18nProvider': { I18nProvider: 'i18n' },
  }
  const { default: App } = load('../../App.tsx', modules, { window: { location }, URLSearchParams })
  assert.equal(find(App(), 'launchpad'), undefined)
  const { children } = find(App(), 'suspense')
  assert.equal((await children.type.loader()).default, 'standalone')
  location.search = ''
  assert.ok(find(App(), 'launchpad'))
})

const settle = () => new Promise(resolve => setImmediate(resolve))
const shortcut = { key: 'editor', kind: 'shortcut', icon: { path: 'editor.lnk', id: 'editor' } }

function createMocks() {
  const calls = []
  const events = new Map()
  const currentWindow = {
    async listen(name, handler) {
      events.set(name, handler)
      return () => {
        if (events.get(name) === handler) events.delete(name)
      }
    },
  }
  const search = {
    keyword: '',
    resultKeyword: '',
    isKeywordCommitted: true,
    settings: { autoSelectFirst: true, openOnEnter: true, openOnDoubleClick: false },
    selectedIndex: 0,
    totalResults: 2,
    getItemAt: index => ({ path: 'file-' + index }),
    setSelectedIndex: index => (search.selectedIndex = index),
    setKeyword: keyword => (search.keyword = keyword),
    submitSearch: () => calls.push('submit'),
    recordCurrentSearch: async () => calls.push('history'),
  }
  const matches = []
  return { currentWindow, events, calls, search, matches }
}

function createRenderer() {
  let slot = 0
  let sessionKey
  const state = []
  const effects = []
  const cleanups = []
  const react = {
    useRef: initial => (state[slot++] ??= { current: initial }),
    useState(initial) {
      const index = slot++
      if (!(index in state)) state[index] = initial
      return [
        state[index],
        value => {
          state[index] = typeof value === 'function' ? value(state[index]) : value
        },
      ]
    },
    useMemo: create => create(),
    useCallback: callback => (state[slot++] ??= callback),
    useEffect(run, deps) {
      const index = slot++
      if (!state[index] || deps.some((value, i) => value !== state[index][i])) {
        effects.push(() => {
          cleanups[index]?.()
          cleanups[index] = run()
        })
      }
      state[index] = deps
    },
    useLayoutEffect: run => run(),
  }
  function renderSession(SearchWindow, search) {
    slot = 0
    const session = SearchWindow()
    if (sessionKey !== session?.key) {
      sessionKey = session?.key
      cleanups.splice(slot).forEach(cleanup => cleanup?.())
      state.length = slot
      search.keyword = ''
      search.resultKeyword = ''
    }
    return session && session.type(session.props)
  }
  return { react, renderSession, effects }
}

async function mountWindow({
  showMenu = () => null,
  checkFocus = () => true,
  onShow,
  onClaim,
  onHide,
  pending = true,
} = {}) {
  const { currentWindow, events, calls, search, matches } = createMocks()
  const { react, renderSession, effects } = createRenderer()
  let session = pending ? 1 : 0
  let open = pending
  const modules = {
    react,
    '@tauri-apps/api/core': {
      invoke: async (name, args) => {
        if (name === 'take_search_window_request') {
          if (!pending) return null
          pending = false
          const requested = session
          await onClaim?.(requested)
          return requested
        }
        if (name === 'show_shell_context_menu') return showMenu(args)
        if (name.endsWith('_search_window') || name.includes('search_window_')) {
          assert.equal(args.session, session)
        }
        if (name === 'hide_search_window') {
          calls.push('hide search')
          open = false
          return onHide?.()
        }
        if (name === 'check_search_window_focus') return checkFocus(args.restoreInput)
        calls.push([name, args?.path ?? args?.expanded])
        if (name === 'show_search_window') {
          await onShow?.(events)
          return open && args.session === session
        }
      },
    },
    '@tauri-apps/api/window': { getCurrentWindow: () => currentWindow },
    'lucide-react': { Search: 'icon', X: 'icon' },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/input': { Input: 'input' },
    '@/components/ui/toast': { useToast: () => ({ error: () => calls.push('error') }) },
    '@/lib/i18n': { useI18n: () => ({ t: value => value }), translate: value => value },
    '@/lib/search/useSearch': { useSearch: () => search },
    '@/lib/search/useShortcutSearchResults': {
      useShortcutSearchResults: () => ({
        results: matches,
        recordLaunch: async id => calls.push(id),
      }),
    },
    '@/lib/search/api': { recordSearchResultRun: async path => calls.push(['run', path]) },
    '@/stores/iconStore': { useIconStore: read => read({ invalidIcons: {}, fetchIcons() {} }) },
    './searchNavigation': navigation,
    './SearchResultsList': { SearchResultsList: 'files' },
    './ShortcutSearchResults': { ShortcutSearchResults: 'matches' },
  }
  modules['./useStableSearchEvent'] = load('./useStableSearchEvent.ts', modules)
  modules['./useSearchResultLaunch'] = load('./useSearchResultLaunch.ts', modules)
  modules['./useSearchWindowResults'] = load('./useSearchWindowResults.ts', modules)
  const { default: SearchWindow } = load('./SearchWindow.tsx', modules, {
    window: { devicePixelRatio: 1.25 },
    console: { error: () => calls.push('error') },
  })
  const field = { focus: () => calls.push('focus') }
  function render() {
    const tree = renderSession(SearchWindow, search)
    const input = find(tree, 'input')
    if (input) {
      input.ref.current = field
      field.value = input.value
    }
    effects.splice(0).forEach(run => run())
    return {
      input,
      bar: find(tree, 'div'),
      results: find(tree, 'section'),
      files: find(tree, 'files'),
      matches: find(tree, 'matches'),
      key: (key, options) =>
        tree.props.onKeyDown({
          target: field,
          key,
          preventDefault() {},
          nativeEvent: {},
          ...options,
        }),
    }
  }
  assert.equal(render().input, undefined)
  await settle()
  async function shortcut() {
    open = !open
    pending = open
    if (open) {
      session++
      events.get('search:open')()
    } else {
      events.get('search:closed')({ payload: session })
    }
    await settle()
  }
  return { calls, search, events, render, matches, shortcut }
}

async function mount(showMenu, checkFocus, onShow) {
  const window = await mountWindow({ showMenu, checkFocus, onShow })
  const { render, calls, search } = window
  const initial = render()
  await settle()
  assert.deepEqual(calls.splice(0), [['show_search_window', undefined], 'focus'])
  initial.input.onChange({ target: { value: 'editor' } })
  search.resultKeyword = 'editor'
  assert.equal(render().input.value, 'editor')
  assert.deepEqual(calls.splice(0), [['set_search_window_expanded', true]])
  return window
}

test('warmup stays hidden, then the very first empty search dismisses on outside focus', async () => {
  const { render, calls, events, shortcut } = await mountWindow({
    pending: false,
    checkFocus: () => false,
  })
  assert.equal(render().input, undefined)
  assert.deepEqual(calls, [])
  await shortcut()
  assert.equal(render().input.value, '')
  await settle()
  assert.deepEqual(calls.splice(0), [['show_search_window', undefined], 'focus'])
  events.get('search:deactivated')({ payload: 1 })
  await settle()
  assert.equal(render().input, undefined)
  assert.deepEqual(calls, ['hide search'])
})

test('a shortcut during startup opens once even if the wakeup arrives after registration', async () => {
  const { render, calls, events } = await mountWindow()
  assert.equal(render().input.value, '')
  await settle()
  render().input.onChange({ target: { value: 'typed' } })
  events.get('search:open')()
  await settle()
  assert.equal(render().input.value, 'typed')
  assert.deepEqual(calls, [
    ['show_search_window', undefined],
    'focus',
    ['set_search_window_expanded', true],
  ])
})

test('the 52px input stays fixed while typing and clearing resizes only the results', async () => {
  const { render, calls } = await mount()
  const { bar, input, files } = render()
  assert.ok(bar.className.split(' ').includes('h-[52px]'))
  assert.ok(bar.className.split(' ').includes('shrink-0'))
  assert.ok(files.visible)
  input.onChange({ target: { value: 'edit' } })
  render()
  assert.deepEqual(calls, [])
  input.onChange({ target: { value: '' } })
  const collapsed = render()
  assert.equal(collapsed.bar.className, bar.className)
  assert.equal(collapsed.files, undefined)
  assert.deepEqual(calls.splice(0), [['set_search_window_expanded', false]])
  collapsed.input.onChange({ target: { value: 'again' } })
  render()
  assert.deepEqual(calls, [['set_search_window_expanded', true]])
})

test('shortcut reopen focuses a new session, Escape hides only the search window', async () => {
  const { render, shortcut, calls } = await mount()
  render().key('Escape')
  await settle()
  assert.equal(render().input, undefined)
  assert.deepEqual(calls.splice(0), ['hide search'])
  await shortcut()
  assert.equal(render().input.value, '')
  await settle()
  assert.deepEqual(calls, [['show_search_window', undefined], 'focus'])
})

test('the shortcut unmounts empty or expanded search and only a new gesture reopens it', async () => {
  for (const keyword of ['', 'editor']) {
    const { render, shortcut, calls, events } = await mountWindow({
      checkFocus: () => assert.fail('closing search must not depend on foreground focus'),
    })
    render().input.onChange({ target: { value: keyword } })
    assert.equal(Boolean(render().results), Boolean(keyword))
    await settle()
    calls.length = 0
    await shortcut()
    assert.equal(render().input, undefined)
    assert.equal(events.has('search:deactivated'), false)
    events.get('search:open')() // Late wakeup for the same shortcut.
    await settle()
    assert.equal(render().input, undefined)
    assert.deepEqual(calls, [])
    await shortcut()
    assert.equal(render().input.value, '')
    await settle()
    assert.deepEqual(calls, [['show_search_window', undefined], 'focus'])
  }
})

test('cancelled startup claims and late close or blur notifications cannot replace a new query', async () => {
  const claim = Promise.withResolvers()
  const { render, calls, events, shortcut } = await mountWindow({
    onClaim: session => (session === 1 ? claim.promise : undefined),
    checkFocus: () => false,
  })
  await shortcut()
  assert.equal(render().input, undefined)
  await shortcut()
  render().input.onChange({ target: { value: 'new query' } })
  render()
  await settle()
  assert.deepEqual(calls.splice(0), [
    ['set_search_window_expanded', true],
    ['show_search_window', undefined],
    'focus',
  ])
  claim.resolve()
  events.get('search:closed')({ payload: 1 })
  events.get('search:deactivated')({ payload: 1 })
  await settle()
  assert.equal(render().input.value, 'new query')
  assert.deepEqual(calls, [])
})

test('late show and hide completions cannot focus or unmount a newer session', async () => {
  const show = Promise.withResolvers()
  const hide = Promise.withResolvers()
  let first = true
  const { render, calls, shortcut } = await mountWindow({
    onShow: () => (first ? show.promise : undefined),
    onHide: () => hide.promise,
  })
  render()
  await settle()
  assert.deepEqual(calls.splice(0), [['show_search_window', undefined]])
  first = false
  await shortcut()
  assert.equal(render().input, undefined)
  await shortcut()
  render()
  await settle()
  render().key('Escape')
  await shortcut()
  assert.equal(render().input.value, '')
  await settle()
  assert.deepEqual(calls.splice(0), [
    ['show_search_window', undefined],
    'focus',
    'hide search',
    ['show_search_window', undefined],
    'focus',
  ])
  show.resolve()
  hide.resolve()
  await settle()
  assert.equal(render().input.value, '')
  assert.deepEqual(calls, [])
})

test('a transient deactivation during initial show is checked after activation completes', async () => {
  let activated = false
  const checks = []
  const { render } = await mount(
    undefined,
    () => {
      checks.push(activated)
      return activated
    },
    events => {
      events.get('search:deactivated')({ payload: 1 })
      activated = true
    }
  )
  assert.deepEqual(checks, [true])
  assert.ok(render().files.visible)
})

test('only confirmed window deactivation dismisses each search state once and removes its listener', async () => {
  for (const status of ['collapsed', 'results', 'loading', 'empty']) {
    let active = true
    const { render, calls, events, search, shortcut } = await mount(undefined, () => active)
    if (status === 'collapsed') render().input.onChange({ target: { value: '' } })
    if (status === 'loading') search.loading = true
    if (status === 'empty') search.totalResults = search.loadedCount = 0
    const { input } = render()
    calls.length = 0
    const deactivate = () => events.get('search:deactivated')({ payload: 1 })
    deactivate()
    await settle()
    assert.equal(render().input.value, input.value)
    active = false
    deactivate()
    deactivate()
    await settle()
    assert.deepEqual(calls.splice(0), ['hide search'])
    assert.equal(render().input, undefined)
    assert.equal(events.has('search:deactivated'), false)
    active = true
    await shortcut()
    assert.equal(render().input.value, '')
    await settle()
    assert.deepEqual(calls, [['show_search_window', undefined], 'focus'])
  }
})

test('deactivation during a native menu waits for cancellation and never refocuses another window', async () => {
  for (const active of [true, false]) {
    const menu = Promise.withResolvers()
    const checks = []
    const { render, calls, events } = await mount(
      () => menu.promise,
      restore => {
        checks.push(restore)
        return active
      }
    )
    const { files, key } = render()
    const request = files.onContextMenu({ clientX: 10, clientY: 50 }, files.getItemAt(1))
    events.get('search:deactivated')({ payload: 1 })
    key('Escape')
    await settle()
    assert.deepEqual(checks, [])
    assert.deepEqual(calls, [])
    menu.resolve(null)
    await request
    await settle()
    assert.deepEqual(checks, [true])
    assert.deepEqual(calls, [active ? 'focus' : 'hide search'])
    assert.equal(render().input?.value, active ? 'editor' : undefined)
  }
})

test('old focus checks and menu completions cannot dismiss or refocus a reopened session', async () => {
  for (const verb of [null, 'open']) {
    const menu = Promise.withResolvers()
    const focus = Promise.withResolvers()
    const { render, calls, events, shortcut } = await mount(
      () => menu.promise,
      () => focus.promise
    )
    const { files } = render()
    events.get('search:deactivated')({ payload: 1 })
    const request = files.onContextMenu({ clientX: 10, clientY: 50 }, files.getItemAt(1))
    await shortcut()
    assert.equal(render().input, undefined)
    await shortcut()
    render().input.onChange({ target: { value: 'editor' } })
    render()
    await settle()
    calls.length = 0
    focus.resolve(false)
    menu.resolve(verb)
    await request
    await settle()
    assert.equal(render().input.value, 'editor')
    assert.deepEqual(calls, [])
  }
})

test('arrow navigation keeps the selected file when more app matches arrive before Enter', async () => {
  const { render, calls, matches } = await mount()
  matches.push(shortcut)
  assert.equal(render().matches.selectedIndex, 0)
  render().key('ArrowDown')
  assert.equal(render().files.selectedIndex, 0)
  render().key('ArrowDown')
  matches.unshift({ ...shortcut, key: 'new' })
  assert.equal(render().files.selectedIndex, 1)
  render().key('Enter')
  await settle()
  assert.deepEqual(calls, [['launch_app', 'file-1'], 'hide search', 'history', ['run', 'file-1']])
})

test('clicking a best match launches the app without toggling the launchpad', async () => {
  const { render, calls, matches } = await mount()
  matches.push(shortcut)
  const section = render().matches
  assert.equal(section.openOnDoubleClick, false)
  await section.onActivate(section.items[0])
  assert.deepEqual(calls, [['launch_app', 'editor.lnk'], 'hide search', 'editor'])
})

test('native menus use the clicked Shell entry and restore the search on cancellation', async () => {
  const requests = []
  const { render, calls, matches } = await mount(({ path, iconId, anchor, revealLabel }) => {
    assert.equal(revealLabel, '打开所在文件夹')
    requests.push([path, iconId, anchor.x, anchor.y])
    return null
  })
  const folder = { kind: 'file', key: 'dir', hit: { path: 'folder', isFolder: true } }
  const document = {
    ...shortcut,
    icon: { id: 'doc', shell_path: 'source.pdf', path: 'entry.lnk', target_path: 'other' },
  }
  matches.push(folder, document, shortcut)
  const { files, matches: best } = render()
  const event = { clientX: 42, clientY: 108, defaultPrevented: true }
  await files.onContextMenu(event, files.getItemAt(1))
  await files.onContextMenu(event, { path: 'directory', isFolder: true })
  for (const item of best.items) await best.onContextMenu(event, item)
  await best.onContextMenu(event, { ...shortcut, icon: { ...shortcut.icon, hiddenEntry: true } })
  await files.onContextMenu(event, { path: '  ' })
  assert.deepEqual(requests, [
    ['file-1', undefined, 53, 135],
    ['directory', undefined, 53, 135],
    ['folder', undefined, 53, 135],
    ['source.pdf', 'doc', 53, 135],
    ['editor.lnk', 'editor', 53, 135],
  ])
  assert.deepEqual(calls, Array(5).fill('focus'))
  assert.equal(render().input.value, 'editor')
  render().key('ArrowDown')
  assert.equal(render().matches.selectedIndex, 1)
})

test('a failed menu keeps the results and an executed Shell command dismisses only search', async () => {
  let fail = true
  const { render, calls } = await mount(() => {
    if (fail) throw Error('missing file')
    return 'properties'
  })
  const { files } = render()
  const event = { clientX: 16, clientY: 80 }
  await files.onContextMenu(event, files.getItemAt(1))
  assert.deepEqual(calls.splice(0), ['error', 'focus'])
  assert.equal(render().input.value, 'editor')
  assert.ok(render().files.visible)
  fail = false
  await files.onContextMenu(event, files.getItemAt(1))
  await settle()
  assert.deepEqual(calls, ['hide search'])
  assert.equal(render().input, undefined)
})

test('revealing a folder uses the right-clicked path and dismisses search without launching the selection', async () => {
  const requests = []
  const { render, calls, matches } = await mount(({ path }) => {
    requests.push(path)
    return 'reveal'
  })
  matches.push(shortcut)
  const { files, matches: best } = render()
  assert.equal(best.selectedIndex, 0)
  await files.onContextMenu({ clientX: 12, clientY: 60 }, { path: 'folder', isFolder: true })
  await settle()
  assert.deepEqual(requests, ['folder'])
  assert.deepEqual(calls, ['hide search'])
  assert.equal(render().input, undefined)
})

test('a delayed Shell command cannot hide a newer query', async () => {
  const pending = Promise.withResolvers()
  const { render, calls } = await mount(() => pending.promise)
  const { files, input } = render()
  const request = files.onContextMenu({ clientX: 30, clientY: 100 }, files.getItemAt(0))
  input.onChange({ target: { value: 'new query' } })
  assert.equal(render().input.value, 'new query')
  pending.resolve('open')
  await request
  assert.deepEqual(calls, [])
})

test('stale files, IME confirmation and repeated Enter cannot launch a target', async () => {
  const { render, calls, search } = await mount()
  render().key('Enter', { nativeEvent: { isComposing: true } })
  render().key('Enter', { repeat: true })
  search.resultKeyword = 'old'
  assert.equal(render().files, undefined)
  render().key('Enter')
  search.isKeywordCommitted = false
  render().key('Enter')
  await settle()
  assert.deepEqual(calls, ['submit'])
})
