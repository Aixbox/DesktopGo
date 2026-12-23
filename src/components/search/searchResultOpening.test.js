import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsxRuntime from 'react/jsx-runtime'
import ts from 'typescript'
import * as clickPolicy from './searchResultClick.ts'

function compile(file) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
}

function load(compiled, modules, globals = {}) {
  const exports = {}
  runInNewContext(compiled, {
    ...globals,
    exports,
    console: { error() {} },
    require: name => {
      if (name === 'react/jsx-runtime') return jsxRuntime
      if (name === '@/lib/i18n') return { translate: text => text, useI18n() {} }
      if (name in modules) return modules[name]
      assert.ok(name.startsWith('./') || name === '@/components/ui/button')
      const component = name.split('/').at(-1)
      return { [component]: component }
    },
  })
  return exports
}

const panelModule = compile('./SearchPanel.tsx')
const panelModules = {
  react: {
    useCallback: handler => handler,
    useEffect() {},
    useLayoutEffect() {},
    useState: value => [value],
    useRef: current => ({ current }),
  },
  'framer-motion': {
    AnimatePresence: 'presence',
    motion: { div: 'div' },
    useReducedMotion: () => true,
  },
  'lucide-react': { MousePointerClick: 'pointer', RefreshCw: 'refresh' },
}
const { SearchPanel } = load(panelModule, panelModules)

function renderPanel(overrides, render = SearchPanel) {
  return render({
    session: 0,
    visible: true,
    source: 'all',
    keyword: 'app',
    iconResults: [],
    totalResults: 0,
    loadedCount: 0,
    hasCommittedQuery: true,
    openOnDoubleClick: true,
    ...overrides,
  })
}

function* descendants(node) {
  if (Array.isArray(node)) {
    for (const child of node) yield* descendants(child)
  } else if (node != null) {
    yield node
    if (node.props) yield* descendants(node.props.children)
  }
}

const shortcut = { kind: 'shortcut', key: 'editor', icon: { id: 'editor', path: 'editor.lnk' } }
const file = { kind: 'file', key: 'report', hit: { path: 'report.pdf' } }

test('the search panel stacks above page navigation and below the search input', () => {
  const panel = renderPanel({ totalResults: 40 })
  const layer = Number(panel.props.className.match(/\bz-\[?(\d+)/)?.[1])
  assert.ok(layer > 30 && layer < 40)
})

test('a new search session discards the previous exit animation while ordinary closes can fade', () => {
  const presence = props =>
    [...descendants(renderPanel(props))].find(node => node.type === 'presence')
  const results = presence({ totalResults: 40 })
  const closed = presence({ visible: false })
  const launched = presence({ visible: false, session: 1, keyword: '' })
  assert.equal(closed.key, results.key)
  assert.notEqual(launched.key, results.key)
  assert.equal(launched.props.children, null)
  assert.equal(presence({ session: 1, keyword: '' }).key, launched.key)
})

test('reopening search starts at the current content height even during a previous exit', () => {
  let observeLayout
  let onResize
  let observed
  let reducedMotion = false
  const { SearchPanel: render } = load(
    panelModule,
    {
      ...panelModules,
      react: { ...panelModules.react, useLayoutEffect: effect => (observeLayout = effect) },
      'framer-motion': { ...panelModules['framer-motion'], useReducedMotion: () => reducedMotion },
    },
    {
      ResizeObserver: class {
        constructor(callback) {
          onResize = callback
        }
        observe(element) {
          observed = element
        }
        disconnect() {
          observed = null
        }
      },
    }
  )
  const viewport = { style: { removeProperty: name => delete viewport.style[name] } }
  const content = {}
  function open(overrides) {
    const nodes = [...descendants(renderPanel(overrides, render))]
    const body = nodes.find(node => node.props?.ref && node.props.children?.props?.ref)
    assert.equal(body.props.animate?.height, undefined)
    assert.equal(body.props.style?.height, undefined)
    body.props.ref.current = viewport
    body.props.children.props.ref.current = content
    return observeLayout()
  }

  const closeResults = open({ totalResults: 40 })
  assert.equal(observed, content)
  onResize([{ contentRect: { height: 520 } }])
  assert.equal(viewport.style.height, '520px')
  closeResults()
  assert.equal(observed, null)
  const closeHistory = open({ keyword: '', hasCommittedQuery: false })
  assert.equal(viewport.style.height, undefined)
  onResize([{ contentRect: { height: 96 } }])
  assert.equal(viewport.style.height, '96px')
  closeHistory()

  reducedMotion = true
  open({ source: 'icons', keyword: '' })
  assert.equal(observed, null)
  assert.equal(viewport.style.height, undefined)
})

const { SearchResultRow, SearchResultPlaceholder } = load(compile('./SearchResultRow.tsx'), {
  react: { memo: component => component },
  '@/lib/search/highlight': {},
  './searchResultClick': clickPolicy,
})

const shortcutModules = {
  react: {
    useEffect() {},
    useMemo: create => create(),
    useRef: current => ({ current }),
    useState: create => [create()],
  },
  'lucide-react': { AppWindow: 'app', Folder: 'folder' },
  '@/components/icons/IconContextMenu': { IconContextMenu: 'IconContextMenu' },
  '@/components/ui/native-scroll-area': { NativeScrollArea: 'NativeScrollArea' },
  '@/stores/iconStore': { useIconStore: () => ({ iconSize: 'medium', titleLineCount: 'one' }) },
  '@/lib/search/highlight': { buildFuzzyHighlightSegments: () => [] },
  '@/types': { ICON_SIZE_CONFIG: { medium: { containerWidth: 70, imgSize: 40 } } },
  './useVisibleSearchIcons': {
    useVisibleSearchIcons: () => () => ({ iconBase64: '', fallbackIconBase64: '' }),
  },
  './useStableSearchEvent': { useStableSearchEvent: handler => handler },
  './shortcutGridLayout': { SHORTCUT_GRID_COLUMN_GAP: 8 },
  './searchResultClick': clickPolicy,
}
const shortcutModule = compile('./ShortcutSearchResults.tsx')
const { ShortcutSearchResults } = load(shortcutModule, shortcutModules)

const imageModule = compile('./SearchIcon.tsx')

function imageRenderer() {
  let state = []
  let depth = 0
  const { SearchIcon } = load(imageModule, {
    react: {
      useState(initial) {
        const slot = state[depth]
        slot.status ??= initial
        return [slot.status, value => (slot.status = value)]
      },
    },
  })
  return props => {
    depth = 0
    let node = SearchIcon(props)
    while (typeof node?.type === 'function') {
      if (state[depth]?.key !== node.key) {
        state = state.slice(0, depth)
        state.push({ key: node.key })
      }
      node = node.type(node.props)
      depth++
    }
    state.length = depth
    return node
  }
}

test('a file row falls back to the Shell type icon and drops failed images on reuse', () => {
  const render = imageRenderer()
  const row = SearchResultRow({ item: file.hit, iconBase64: 'broken', fallbackIconBase64: 'type' })
  const { props } = [...descendants(row)].find(node => node.type === 'SearchIcon')
  const exact = render(props)
  assert.equal(exact.props.src, 'broken')
  assert.match(exact.props.className, /invisible/)
  exact.props.onError()
  const type = render(props)
  assert.equal(type.props.src, 'type')
  type.props.onLoad()
  assert.doesNotMatch(render(props).props.className, /invisible/)
  type.props.onError()
  assert.equal(render(props).type, 'span')
  assert.equal(render(props).type, 'span')
  const next = { ...props, src: 'new folder' }
  assert.match(render(next).props.className, /invisible/)
  render(next).props.onLoad()
  assert.equal(render(next).props.src, 'new folder')
  assert.doesNotMatch(render(next).props.className, /invisible/)
})

test('a late type icon preserves a loaded exact icon and can replace a failed one', () => {
  const render = imageRenderer()
  const exact = { src: 'exact', className: 'icon' }
  render(exact).props.onLoad()
  const both = { ...exact, fallbackSrc: 'type' }
  assert.equal(render(both).props.className, 'icon')
  render(exact).props.onError()
  assert.equal(render(exact), null)
  assert.equal(render({ ...exact, fallbackSrc: 'exact' }), null)
  assert.equal(render(both).props.src, 'type')
  assert.equal(render({ src: '' }), null)
  assert.equal(render(exact).props.src, 'exact')
})

test('only missing and failed shortcut artwork requests Shell icons, including folders', () => {
  let failed = new Map()
  let requests
  const { ShortcutSearchResults: render } = load(shortcutModule, {
    ...shortcutModules,
    react: {
      ...shortcutModules.react,
      useState: () => [failed, update => (failed = update(failed))],
    },
    './useVisibleSearchIcons': {
      useVisibleSearchIcons(items) {
        requests = items
        return path => ({ iconBase64: 'exact ' + path, fallbackIconBase64: 'type' })
      },
    },
  })
  const icon = { ...shortcut.icon, target_path: 'editor.exe', icon_base64: 'thumbnail' }
  const renderShortcut = (mode, icon) => {
    const tree = render({ mode, items: [{ ...shortcut, icon }] })
    return [...descendants(tree)].find(node => node.type === 'SearchIcon').props
  }
  const app = renderShortcut('standalone', icon)
  assert.equal(requests.length, 0)
  assert.equal(app.src, 'thumbnail')
  app.onError()
  assert.equal(renderShortcut('standalone', icon).fallback.props.src, 'exact editor.exe')
  assert.equal(requests[0].path, 'editor.exe')
  assert.equal(requests[0].isFolder, false)
  assert.equal(renderShortcut('grid', { ...icon, icon_base64: 'new' }).src, 'new')
  assert.equal(requests.length, 0)
  assert.equal(renderShortcut('compact', { path: 'dir', item_type: 'folder' }).src, 'exact dir')
  assert.equal(requests[0].isFolder, true)
})

test('right-click targets the current row or standalone best match without launching it', () => {
  const selected = []
  const targets = []
  const props = {
    onSelect: index => selected.push(index),
    onActivate: () => assert.fail('unexpected activation'),
    onContextMenu: (_, item) => targets.push(item),
  }
  const buttons = tree => [...descendants(tree)].filter(node => node.type === 'button')
  const row = SearchResultRow({ ...props, index: 301, item: file.hit })
  assert.ok(![...descendants(row)].some(node => node.type === 'FileResultContextMenu'))
  const items = [shortcut, file]
  const best = ShortcutSearchResults({ ...props, mode: 'standalone', items })
  for (const { props: button } of [...buttons(row), ...buttons(best)]) {
    const events = []
    button.onContextMenu({
      button: 2,
      defaultPrevented: true,
      preventDefault: () => events.push('prevent'),
      stopPropagation: () => events.push('stop'),
    })
    assert.deepEqual(events, ['prevent', 'stop'])
  }
  assert.deepEqual(selected, [301, 0, 1])
  assert.deepEqual(targets, [file.hit, shortcut, file])
  for (const mode of ['compact', 'grid']) {
    const panel = ShortcutSearchResults({ ...props, mode, items: [shortcut] })
    assert.equal(buttons(panel)[0].props.onContextMenu, undefined)
  }
  assert.equal(buttons(SearchResultRow({ item: file.hit }))[0].props.onContextMenu, undefined)
  assert.equal(SearchResultPlaceholder({ top: 0, height: 60 }).props.onContextMenu, undefined)
})

test('launchpad rows, compact matches and shortcut tiles target their own context menu', () => {
  const folder = { path: 'C:/notes', parent: 'C:/', isFolder: true }
  for (const [layout, result, expectedMenu] of [
    ['grid', shortcut, 'IconContextMenu'],
    ['compact', shortcut, 'IconContextMenu'],
    ['compact', file, 'FileResultContextMenu'],
    ['list', file.hit, 'FileResultContextMenu'],
    ['list', folder, 'FileResultContextMenu'],
  ]) {
    const selected = []
    const activated = []
    const props = {
      onSelect: index => selected.push(index),
      onActivate: item => activated.push(item),
      openOnDoubleClick: false,
    }
    const tree =
      layout === 'list'
        ? SearchResultRow({ ...props, index: 301, item: result })
        : ShortcutSearchResults({ ...props, mode: layout, items: [result] })
    const menu = [...descendants(tree)].find(node => node.type === expectedMenu).props
    if (result === shortcut) {
      assert.equal(menu.icon, shortcut.icon)
      assert.equal(menu.variant, 'search')
    } else {
      assert.equal(menu.item, result.hit ?? result)
    }
    menu.children.props.onContextMenuCapture()
    assert.deepEqual(selected, [layout === 'list' ? 301 : 0])
    assert.deepEqual(activated, [])
    menu.onOpen()
    assert.deepEqual(activated, [result])
  }
})

for (const openOnDoubleClick of [false, true]) {
  const mode = openOnDoubleClick ? 'double-click' : 'single-click'

  test(`the panel passes the ${mode} setting to every visible section and shows one matching hint`, () => {
    const hint = openOnDoubleClick ? '单击选中，双击打开' : '单击打开'
    for (const [overrides, count] of [
      [{ source: 'icons', iconResults: [shortcut] }, 1],
      [{ source: 'everything', totalResults: 3 }, 1],
      [{ iconResults: [file], totalResults: 3 }, 2],
      [{ iconResults: [shortcut] }, 1],
      [{ loadedCount: 4 }, 1],
      [{}, 0],
      [{ keyword: '', hasCommittedQuery: false }, 0],
      [{ error: 'unavailable', totalResults: 3 }, 0],
    ]) {
      const nodes = [...descendants(renderPanel({ ...overrides, openOnDoubleClick }))]
      const sections = nodes.filter(node =>
        ['ShortcutSearchResults', 'SearchResultsList'].includes(node.type)
      )
      assert.equal(sections.length, count)
      for (const section of sections) {
        assert.equal(section.props.openOnDoubleClick, openOnDoubleClick)
      }
      const hints = nodes.filter(node => typeof node === 'string' && node.includes('单击'))
      assert.deepEqual(hints, count ? [hint] : [])
    }
  })

  test(`${mode} opens each result once without activating on hover`, () => {
    for (const [layout, item] of [
      ['grid', shortcut],
      ['compact', shortcut],
      ['compact', file],
      ['standalone', shortcut],
      ['standalone', file],
      ['list', file.hit],
    ]) {
      const opened = []
      const selected = []
      const props = {
        openOnDoubleClick,
        onActivate: result => opened.push(result),
        onSelect: index => selected.push(index),
      }
      const tree =
        layout === 'list'
          ? SearchResultRow({ ...props, index: 0, item, onHover: props.onSelect })
          : ShortcutSearchResults({ ...props, mode: layout, items: [item] })
      const button = [...descendants(tree)].find(node => node.type === 'button').props
      button.onMouseEnter()
      assert.deepEqual(selected, [0])
      assert.deepEqual(opened, [])
      button.onClick({ detail: 1 })
      assert.deepEqual(selected, [0, 0])
      assert.deepEqual(opened, openOnDoubleClick ? [] : [item])
      button.onClick({ detail: 2 })
      button.onDoubleClick?.()
      assert.deepEqual(opened, [item])
    }
  })
}

const launchModule = compile('./useSearchResultLaunch.ts')

function createLaunch(launchApp) {
  const events = []
  const active = { current: null }
  let cleanup
  const { useSearchResultLaunch } = load(launchModule, {
    react: {
      useRef: () => active,
      useLayoutEffect: effect => {
        cleanup = effect()
      },
    },
    '@/components/ui/toast': { useToast: () => ({ error: () => events.push('error') }) },
    '@/lib/search/api': { recordSearchResultRun: async path => events.push(`run ${path}`) },
  })
  const actions = useSearchResultLaunch({
    keyword: 'app',
    source: 'all',
    filter: 'all',
    visible: true,
    launchApp,
    onSuccess: () => events.push('close'),
    recordCurrentSearch: () => Promise.withResolvers().promise,
    recordShortcutLaunch: async id => events.push(`shortcut ${id}`),
  })
  return { ...actions, events, cleanup }
}

test('shortcut, best-match and file activation close on success without waiting for history', async () => {
  const paths = []
  const session = createLaunch(async path => paths.push(path))
  await session.activateBestMatch(shortcut)
  await session.activateBestMatch(file)
  await session.launchSearchItem('video.mp4')
  assert.deepEqual(paths, ['editor.lnk', 'report.pdf', 'video.mp4'])
  assert.deepEqual(session.events, [
    'close',
    'shortcut editor',
    'close',
    'run report.pdf',
    'close',
    'run video.mp4',
  ])
})

test('launch failure keeps results available for retry', async () => {
  const session = createLaunch(async () => {
    throw new Error('missing target')
  })
  await session.activateBestMatch(shortcut)
  await session.launchSearchItem('missing')
  assert.deepEqual(session.events, ['error', 'error'])
})

test('a late launch records usage without dismissing a newer search', async () => {
  const pending = Promise.withResolvers()
  const session = createLaunch(() => pending.promise)
  const opening = session.activateBestMatch(shortcut)
  assert.deepEqual(session.events, [])
  session.cleanup()
  pending.resolve()
  await opening
  assert.deepEqual(session.events, ['shortcut editor'])
})
