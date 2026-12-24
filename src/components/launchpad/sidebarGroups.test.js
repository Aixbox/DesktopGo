import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as dnd from '@dnd-kit/core'
import * as sortable from '@dnd-kit/sortable'
import ts from 'typescript'
import * as folderVisualPolicy from '../icon-grid/views/folderVisualPolicy.ts'
import * as geometry from '../icon-grid/domain/geometry.ts'
import * as pointerCapture from '../icon-grid/hooks/dragPointerCapture.ts'
import { getId } from '../icon-grid/model.ts'

function load(path, modules = {}, globals = {}) {
  const url = new URL(path, import.meta.url)
  const require = createRequire(url)
  const exports = {}
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  })
  runInNewContext(outputText, {
    exports,
    window: { setTimeout },
    ...globals,
    require: name => modules[name] ?? require(name.startsWith('./i18n/') ? name + '.ts' : name),
  })
  return exports
}

function findAll(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(child => findAll(child, predicate))
  if (!node?.props) return []
  if (typeof node.type === 'function') return findAll(node.type(node.props), predicate)
  return [
    ...(predicate(node.props) ? [node.props] : []),
    ...findAll(node.props.children, predicate),
  ]
}

const i18n = load('../../lib/i18n.tsx')
const menu = new Proxy({}, { get: (_, name) => name })

test('the grid menu displays the localized sidebar choice and still dispatches scroll', () => {
  for (const [language, label] of [
    ['zh', '侧栏分组'],
    ['en', 'Sidebar groups'],
  ]) {
    const changes = []
    const { LaunchpadContextMenuContent } = load('./LaunchpadContextMenuContent.tsx', {
      '@/lib/i18n': { translate: key => i18n.translate(key, undefined, language) },
      '@/components/ui/context-menu': menu,
      '@/stores/iconStore': {
        useIconStore: () => ({
          launchpadGridViewMode: 'scroll',
          setLaunchpadGridViewMode: mode => changes.push(mode),
        }),
      },
    })
    const [group, choice] = findAll(
      LaunchpadContextMenuContent({}),
      props => props.value === 'scroll'
    )
    assert.equal(choice.children, label)
    group.onValueChange(choice.value)
    assert.deepEqual(changes, ['scroll'])
  }
})

function loadNavigation(globals, overrides = {}) {
  const react = overrides.react ?? {
    useRef: current => ({ current }),
    useMemo: compute => compute(),
    useEffect() {},
    useState: initial => [initial, () => {}],
  }
  const resize = load(
    '../icon-grid/scroll/useScrollSidebarResize.ts',
    {
      react,
      '../domain/geometry': geometry,
      '../hooks/dragPointerCapture': pointerCapture,
    },
    globals
  )
  return load('../icon-grid/views/ScrollableGroupNavigation.tsx', {
    '../../../lib/i18n': i18n,
    '../model': { getId },
    './folderVisualPolicy': folderVisualPolicy,
    '../scroll/useScrollSidebarResize': resize,
    '../../ui/context-menu': menu,
    '../../ui/input': {},
    react,
    '@dnd-kit/core': {
      DndContext: 'dnd',
      useDndContext: () => ({ active: null }),
      useSensor() {},
      useSensors() {},
    },
    '@dnd-kit/sortable': { SortableContext: 'sortable', useSortable: () => ({}) },
    ...overrides,
  }).ScrollableGroupNavigation
}

// Server rendering keeps the interval between sensor activation and the first layout
// effect open: a fast release here resets DndContext without a public drag-end event.
function mountBeforeDragCommit() {
  const buttons = []
  const Navigation = loadNavigation(undefined, {
    react: React,
    '@dnd-kit/core': dnd,
    '@dnd-kit/sortable': sortable,
    '../../ui/context-menu': {
      ContextMenu: ({ children }) => children,
      ContextMenuTrigger({ children }) {
        // Register the draggable as the mount effect would, without committing a drag.
        const id = children.props['data-scroll-group-id']
        dnd.useDndContext().draggableNodes.set(id, { id, data: { current: {} } })
        const button = React.Children.toArray(children.props.children).find(
          el => el.type === 'button'
        )
        buttons.push(button.props)
        return children
      },
      ContextMenuContent: () => null,
      ContextMenuItem: () => null,
    },
  })
  const selected = []
  renderToStaticMarkup(
    React.createElement(Navigation, {
      sections: ['a', 'b', 'c', 'd'].map((groupId, index) => ({
        groupId,
        index,
        previewItems: [],
      })),
      currentPage: 0,
      containerRef: { current: null },
      onActivePageChange: page => selected.push(page),
      onReorderGroup: assert.fail,
    })
  )
  return { buttons, selected }
}

test('a release or cancellation before drag commit cannot lock subsequent sidebar clicks', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { buttons, selected } = mountBeforeDragCommit()
  const previous = { window: globalThis.window, document: globalThis.document }
  globalThis.window = new EventTarget()
  globalThis.document = Object.assign(new EventTarget(), { getSelection: () => null })
  t.after(() => Object.assign(globalThis, previous))

  function gesture(index, distance, end = 'pointerup') {
    const pointer = type =>
      Object.assign(new Event(type), {
        isPrimary: true,
        button: 0,
        clientX: 0,
        clientY: type === 'pointerdown' ? 0 : distance,
      })
    const button = buttons[index]
    button.onPointerDown({ nativeEvent: pointer('pointerdown') })
    if (distance) document.dispatchEvent(pointer('pointermove'))
    document.dispatchEvent(pointer(end))
    const click = new Event('click', { cancelable: true })
    document.dispatchEvent(click)
    if (!click.cancelBubble && end === 'pointerup') button.onClick(click)
    return click.cancelBubble
  }

  function switchRepeatedly() {
    for (let i = 0; i < 48; i++) {
      const index = [2, 1, 3, 0][i % 4]
      gesture(index, i % 2 ? 4 : 0)
      assert.deepEqual(selected.splice(0), [index], `click ${i + 1} should select group ${index}`)
      t.mock.timers.tick(20)
    }
  }

  switchRepeatedly()
  for (const end of ['pointerup', 'pointercancel']) {
    assert.equal(gesture(1, 7, end), true, 'the real pointer sensor intercepted the drag click')
    t.mock.timers.runAll()
    assert.deepEqual(selected, [])
    switchRepeatedly()
    t.mock.timers.runAll()
    gesture(3, 0)
    assert.deepEqual(selected.splice(0), [3], `a later click must still work after ${end}`)
  }
})

test('only the current sidebar group gets the Dock material in both layouts', () => {
  const ScrollableGroupNavigation = loadNavigation()
  const items = ['x', 'y'].map(key => ({ kind: 'icon', key, icon: {} }))
  for (const sidebarCompact of [false, true]) {
    const calls = []
    const props = {
      sidebarCompact,
      sections: ['a', 'b', 'c', 'd'].map((groupId, index) => ({
        index,
        groupId,
        meta: index === 3 ? { name: 'Code', icon: 'code' } : undefined,
        previewItems: items.slice(0, index),
        itemCount: index,
      })),
      currentPage: 0,
      dragHoveredGroupId: 'b',
      containerRef: { current: { scrollTo: options => calls.push({ ...options }) } },
      onActivePageChange: page => calls.push(page),
      onReorderGroup: (from, to) => calls.push([from, to]),
    }
    const nodes = findAll(ScrollableGroupNavigation(props), () => true)
    const sidebar = nodes.find(props => props['data-scroll-group-sidebar'])
    assert.match(sidebar.className, /launchpad-glass-panel/)
    assert.deepEqual(
      nodes.filter(props => props.className?.includes('launchpad-material-surface')),
      [sidebar]
    )
    assert.ok(nodes.some(props => props.children === '侧栏分组'))
    const viewport = nodes.find(props => props.className?.includes('scroll-grid-sidebar-scroll'))
    assert.match(viewport.className, /overflow-y-auto/)
    const [first, second] = nodes.filter(props => props['data-scroll-group-id'])
    for (const currentPage of [0, 1, 2, 3]) {
      const tree = ScrollableGroupNavigation({ ...props, currentPage })
      const groups = findAll(tree, props => props['data-scroll-group-id'])
      assert.equal(groups.length, 4)
      for (const [index, group] of groups.entries()) {
        const [icon] = findAll(group.children, props =>
          props.className?.includes('scroll-grid-group-icon')
        )
        const [plate] = findAll(icon.children, () => true)
        if (props.sections[index].meta) {
          assert.match(plate.className, /scroll-grid-custom-group-icon/)
        } else {
          assert.match(plate.className, /bg-foreground\/6/)
          assert.match(plate.className, /dark:bg-white\/8/)
        }
        const surfaces = findAll(group.children, props => props['data-folder-tile-material'])
        if (index === currentPage) {
          assert.equal(surfaces.length, 1)
          assert.ok(surfaces[0].className.includes(folderVisualPolicy.DOCK_FOLDER_SURFACE_CLASS))
          assert.equal(surfaces[0]['aria-hidden'], 'true')
          assert.doesNotMatch(group.className, /bg-/)
        } else {
          assert.equal(surfaces.length, 0)
          assert.match(group.className, /hover:bg-\(--scroll-grid-group-hover\)/)
          assert.doesNotMatch(group.className, /(?:^|\s)bg-/)
        }
      }
    }
    const buttons = nodes.filter(props => props.className?.includes('scroll-grid-group-button'))
    assert.equal(buttons[0]['aria-current'], 'page')
    assert.match(first.className, /scroll-grid-group-active/)
    assert.match(second.className, /scroll-grid-group-drop-target/)
    buttons[1].onClick()
    const dnd = nodes.find(props => props.onDragEnd)
    dnd.onDragEnd({ active: { id: 'a' }, over: { id: 'b' } })
    assert.deepEqual(calls, [1, { top: 0, behavior: 'smooth' }, [0, 1]])
  }
})

test('sidebar separator uses the live rem limits and leaves ordering and window dragging alone', () => {
  const rem = 20
  let width = 12 * rem
  let max = width
  let compact = false
  let captured = null
  const properties = new Map()
  const surface = {
    dataset: {},
    style: {
      getPropertyValue: key => properties.get(key) ?? '',
      setProperty: (key, value) => properties.set(key, value),
      removeProperty: key => properties.delete(key),
    },
  }
  const sidebar = { getBoundingClientRect: () => ({ width }) }
  const handle = {
    closest: selector =>
      ({
        '.launchpad-scroll-layout': surface,
        '[data-scroll-group-sidebar]': sidebar,
      })[selector],
    setPointerCapture: id => (captured = id),
    hasPointerCapture: id => captured === id,
    releasePointerCapture: () => (captured = null),
  }
  const Navigation = loadNavigation({
    document: { documentElement: {} },
    getComputedStyle: () => ({ fontSize: rem, minWidth: 4.5 * rem, maxWidth: max }),
  })
  const nodes = findAll(
    Navigation({
      sidebarCompact: compact,
      onSidebarCompactChange: next => (compact = next),
      sections: [],
      onReorderGroup: assert.fail,
    }),
    () => true
  )
  const edge = nodes.find(props => props.role === 'separator')
  assert.equal(edge['data-no-window-drag'], 'true')
  assert.equal(edge['data-grid-mode-nav'], true)
  assert.equal(edge['aria-orientation'], 'vertical')
  assert.equal(i18n.translate(edge.title, undefined, 'en'), 'Resize sidebar')
  edge.ref.current = handle
  const event = {
    button: 0,
    isPrimary: true,
    pointerId: 17,
    clientX: 245,
    currentTarget: handle,
    preventDefault() {},
    stopPropagation() {},
  }
  const requested = () => properties.get('--scroll-grid-sidebar-requested')
  edge.onPointerDown({ ...event, button: 2 })
  edge.onPointerDown({ ...event, isPrimary: false })
  assert.equal(captured, null)
  edge.onPointerDown(event)
  assert.equal(captured, 17)
  assert.equal(surface.dataset.sidebarResizing, 'true')
  edge.onPointerMove({ ...event, clientX: 32, pointerId: 18 })
  assert.equal(requested(), 'var(--scroll-grid-sidebar-max)')
  edge.onPointerMove({ ...event, clientX: 32 })
  assert.equal(requested(), '4.5rem')
  assert.equal(compact, true)
  edge.onPointerUp({ ...event, type: 'pointerup', clientX: 165 })
  assert.equal(requested(), '8rem')
  assert.equal(captured, null)
  assert.equal(surface.dataset.sidebarResizing, undefined)
  edge.onLostPointerCapture(event)
  assert.equal(requested(), '8rem')

  width = 8 * rem
  max = 10.5 * rem
  for (const end of [edge.onPointerCancel, edge.onLostPointerCapture]) {
    edge.onPointerDown(event)
    edge.onPointerMove({ ...event, clientX: 300 })
    assert.equal(requested(), 'var(--scroll-grid-sidebar-max)')
    end(event)
    assert.equal(requested(), '8rem')
    assert.equal(captured, null)
    assert.equal(surface.dataset.sidebarResizing, undefined)
  }
  edge.onKeyDown({ ...event, key: 'ArrowRight' })
  assert.equal(requested(), '8.5rem')
  // The rendered width is still 8rem while the previous key's transition runs.
  edge.onKeyDown({ ...event, key: 'ArrowRight' })
  assert.equal(requested(), '9rem')
  edge.onKeyDown({ ...event, key: 'End' })
  assert.equal(requested(), 'var(--scroll-grid-sidebar-max)')
  edge.onKeyDown({ ...event, key: 'ArrowLeft' })
  assert.equal(requested(), '10rem')
  edge.onKeyDown({ ...event, key: 'Home' })
  assert.equal(requested(), '4.5rem')
  const toggle = nodes.find(props => props['aria-pressed'] === false)
  toggle.onClick()
  assert.equal(requested(), undefined)
  assert.equal(compact, true)
})
