import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as gridTypes from '../../../types/index.ts'
import * as visualPolicy from './folderVisualPolicy.ts'
import * as returnArtwork from './folderReturnArtwork.ts'
import * as returnHandoff from './folderReturnHandoff.ts'
import * as previewPolicy from './folderPreviewPolicy.ts'
import * as iconMetrics from './iconTileMetrics.ts'
import * as slots from '../domain/slots.ts'
import * as widgetResize from '../domain/widgetResize.ts'

const require = createRequire(import.meta.url)
const noop = () => {}
let folderPresent = true
let reducedMotion = false
const react = {
  ...require('react'),
  memo: component => component,
  useMemo: callback => callback(),
  useCallback: callback => callback,
  useRef: value => ({ current: value }),
  useState: value => [value, noop],
  useEffect: noop,
  useLayoutEffect: noop,
}
const modules = {
  react,
  'react/jsx-runtime': require('react/jsx-runtime'),
  'framer-motion': {
    AnimatePresence: 'presence',
    motion: { div: 'div', span: 'motion-span', button: 'motion-button' },
    useIsPresent: () => folderPresent,
    useReducedMotion: () => reducedMotion,
  },
  '@dnd-kit/core': { DndContext: 'dnd', DragOverlay: 'overlay', useDroppable: () => ({}) },
  '@dnd-kit/sortable': { SortableContext: 'sortable', useSortable: () => ({}) },
  '../hooks/gridItemResizeContext': { GridItemResizeContext: { Provider: 'provider' } },
  '../hooks/useCrossPageReorder': {
    useCrossPageReorder: ({ entries }) => ({ entries, flightIds: new Set(), bindNode: noop }),
  },
  '../scroll/useScrollableOuterGridDragWorkflow': {
    useScrollableOuterGridDragWorkflow: ({ committedEntries }) => ({
      entries: committedEntries,
      gridItemRefs: { current: new Map() },
    }),
  },
  '../scroll/useScrollGroupWheel': { useScrollGroupWheel: noop },
  '../../../stores/iconStore': { useIconStore: select => select({ titleLineCount: 'two' }) },
  '../../../lib/i18n': { translate: value => value },
  '@/lib/i18n': { translate: value => value, useI18n: noop },
  '@/components/ui/native-scroll-area': { NativeScrollArea: 'scroll' },
  '@/components/ui/input': { Input: 'input' },
  '../../../types': gridTypes,
  './folderVisualPolicy': visualPolicy,
  './folderReturnArtwork': returnArtwork,
  './folderReturnHandoff': returnHandoff,
  './folderPreviewPolicy': previewPolicy,
  './iconTileMetrics': iconMetrics,
  '../domain/widgetResize': widgetResize,
  '../domain/slots': slots,
  '../../Icon': { Icon: 'icon' },
  './ResizableIcon': { ResizableIcon: 'icon' },
  './OuterFolderTile': { OuterFolderTile: 'folder' },
  './WidgetTile': { WidgetTile: 'widget' },
  './FolderVisuals': { FolderCreatePreview: 'preview' },
  './ScrollableGroupNavigation': { ScrollableGroupNavigation: 'navigation' },
}
function loadView(name) {
  const code = ts.transpileModule(readFileSync(new URL(`./${name}.tsx`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  runInNewContext(code, {
    exports,
    window: { innerWidth: 1000, innerHeight: 800 },
    document: { documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: () => '1.5' }),
    require: key => modules[key] ?? require(key),
  })
  return exports[name]
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  if (!tree?.props) return []
  if (typeof tree.type === 'function') return nodes(tree.type(tree.props))
  return [tree, ...nodes(tree.props.children)]
}
function assertImmediateVisibility(node, hidden) {
  assert.ok(node, 'the real tile must remain mounted')
  assert.match(node.props.className, hidden ? /\bopacity-0\b/ : /\bopacity-100\b/)
  assert.doesNotMatch(node.props.className, /\btransition-(?:opacity|all)\b/)
  assert.doesNotMatch(node.props.style?.transition ?? '', /opacity|all/)
}
const widget = {
  kind: 'widget',
  id: 'widget',
  label: 'Widget',
  provider: 'test',
  spanX: 2,
  spanY: 2,
  minSpanX: 1,
  minSpanY: 1,
  maxSpanX: 3,
  maxSpanY: 3,
}
const items = [
  { kind: 'icon', key: 'app', icon: {} },
  { kind: 'icon', key: 'large', size: '2x2', icon: {} },
  { kind: 'folder', id: 'folder', name: 'Folder', size: '2x2', children: [] },
  widget,
]
for (const name of ['OuterGridPageLayer', 'ScrollableOuterGridView']) {
  const View = loadView(name)
  test(`${name}: all restored item kinds are immediately visible without an alpha fade`, () => {
    for (const item of items) {
      const entry = { id: 'entry', item, row: 0, col: 0, span: { cols: 2, rows: 2 } }
      for (const hidden of [false, true, false]) {
        const hiddenOuterItemIds = hidden ? ['entry'] : []
        const tree = View({
          data: { page: 0, entries: [entry], hiddenOuterItemIds, highlightedOuterItemIds: [] },
          activeSection: { entries: [entry], meta: { itemIds: ['entry'] } },
          sections: [],
          interactive: true,
          columns: 2,
          rows: 2,
          pageCellCount: 4,
          itemWidth: 96,
          itemHeight: 110,
          gridGap: 8,
          iconConfig: { imgSize: 64 },
          selectedSet: new Set(),
          hiddenOuterItemIds,
          highlightedOuterItemIds: [],
          bindTileRef: noop,
        })
        const tile = nodes(tree).find(node => node.props.style?.gridColumn)
        assertImmediateVisibility(tile, hidden)
      }
    }
  })
}

test('folder contents swap with their drag preview without fading the original artwork', () => {
  const View = loadView('FolderModalView')
  const icon = { kind: 'icon', key: 'app', icon: {} }
  for (const hidden of [false, true, false]) {
    const tree = View({
      openFolder: { ...items[2], children: [icon] },
      folderRenderOrder: ['app'],
      folderItemById: new Map([['app', icon]]),
      hiddenItemIds: new Set(hidden ? ['app'] : []),
      selectedSet: new Set(),
      folderColumns: 1,
      folderItemWidth: 96,
      folderItemHeight: 110,
      maxModalWidth: 620,
      maxModalHeight: 480,
    })
    const tile = nodes(tree).find(node => node.props['data-folder-rank'] === 0)
    assertImmediateVisibility(tile, hidden)
  }
})

function folderModalProps(id = 'a') {
  const icon = { kind: 'icon', key: 'app', icon: {} }
  return {
    openFolder: { ...items[2], id, children: [icon] },
    onExitComplete: noop,
    folderRenderOrder: ['app'],
    folderItemById: new Map([['app', icon]]),
    hiddenItemIds: new Set(),
    selectedSet: new Set(),
    folderColumns: 1,
    folderItemWidth: 96,
    folderItemHeight: 110,
    maxModalWidth: 620,
    maxModalHeight: 480,
    folderPanelRef: { current: null },
    folderGridContainerRef: { current: null },
    folderGridRef: { current: null },
  }
}

test('private folder shows just the launch icon without a preview, edit menu or restore row', () => {
  const View = loadView('FolderModalView')
  const props = folderModalProps('hidden-icons')
  const actions = []
  const tree = nodes(
    View({
      ...props,
      launchOnly: true,
      onManageHiddenIcons: () => actions.push('manage'),
      onActivateIcon: item => actions.push(['launch', item.key]),
      onClose: () => actions.push('close'),
    })
  )
  const tile = tree.find(node => node.props['data-folder-rank'] === 0)
  assert.equal(tile.props['data-folder-preview-visible'], undefined)
  const icon = tree.find(node => node.type === 'icon')
  assert.equal(tile.props.children, icon)
  assert.equal(icon.props.disableContextMenu, true)
  icon.props.onActivate()
  const gear = tree.find(node => node.props['aria-label'] === '管理隐藏图标')
  const close = tree.find(node => node.props['aria-label'] === '关闭文件夹')
  assert.equal(gear.type, 'motion-button')
  assert.equal(gear.props.layout, close.props.layout)
  assert.equal(gear.props.transition, close.props.transition)
  assert.equal(gear.props.type, 'button')
  gear.props.onClick({ stopPropagation: noop })
  close.props.onClick({ stopPropagation: noop })
  assert.deepEqual(actions, [['launch', 'app'], 'manage', 'close'])
})

test('modal overflow classification agrees with desktop and Dock preview capacity for all children', () => {
  const View = loadView('FolderModalView')
  const icons = Array.from({ length: 40 }, (_, index) => ({
    kind: 'icon',
    key: `app-${index}`,
    icon: {},
  }))
  for (const size of ['1x1', '1x2', '2x1', '2x2'])
    for (const previewInDock of [false, true]) {
      const props = folderModalProps()
      const tree = nodes(
        View({
          ...props,
          previewInDock,
          openFolder: { ...props.openFolder, size, children: icons },
          folderRenderOrder: [...icons.map(icon => icon.key)].reverse(),
          folderItemById: new Map(icons.map(icon => [icon.key, icon])),
        })
      )
      const visibleCount = previewInDock
        ? 4
        : previewPolicy.getClosedFolderPreviewLayout(size, 40).visibleIconCount
      const rendered = tree.filter(node => node.type === 'icon')
      assert.equal(rendered.length, 40)
      for (const icon of rendered) {
        const originalIndex = Number(icon.props.selectionKey.slice(4))
        assert.equal(icon.props.artworkCrossfade, originalIndex >= visibleCount)
      }
    }
})

test('long folders keep a clipped scroll viewport throughout the shared flight', () => {
  const View = loadView('FolderModalView')
  const props = folderModalProps()
  const icons = Array.from({ length: 40 }, (_, index) => ({
    kind: 'icon',
    key: `app-${index}`,
    icon: {},
  }))
  const tree = nodes(
    View({
      ...props,
      openFolder: { ...props.openFolder, children: icons },
      folderRenderOrder: icons.map(icon => icon.key),
      folderItemById: new Map(icons.map(icon => [icon.key, icon])),
    })
  )
  const scroll = tree.find(node => node.props.className?.includes('folder-modal-scroll'))
  assert.equal(scroll.props['data-folder-scrollable'], 'true')
})

test('scrollable folders move vertical padding into the scroll content while keeping frame height', () => {
  const View = loadView('FolderModalView')
  const props = folderModalProps()
  const icons = Array.from({ length: 40 }, (_, index) => ({
    kind: 'icon',
    key: `app-${index}`,
    icon: {},
  }))
  const tree = nodes(
    View({
      ...props,
      openFolder: { ...props.openFolder, children: icons },
      folderRenderOrder: icons.map(icon => icon.key),
      folderItemById: new Map(icons.map(icon => [icon.key, icon])),
    })
  )
  const panel = tree.find(node => node.props.className?.includes('launchpad-folder-panel'))
  assert.match(panel.props.className, /\bpx-5\b/)
  assert.match(panel.props.className, /\bpy-0\b/)
  assert.equal(panel.props.style.height, '472px')
  const contents = tree.find(node => node.props.className?.includes('folder-modal-contents'))
  assert.match(contents.props.className, /\bh-full\b/)
  const viewport = tree.find(node =>
    node.props.className?.includes('folder-modal-viewport-scrollable')
  )
  assert.equal(viewport.props.style.height, '472px')
  const scroll = tree.find(node => node.props.className?.includes('folder-modal-scroll'))
  assert.equal(scroll.props.style.height, '100%')
  const grid = tree.find(node => node.props.className?.includes('grid content-start'))
  assert.match(grid.props.className, /\bpy-5\b/)
  const panelMotion = tree.find(node => node.props['data-folder-content-clip'] === 'true')
  assert.ok(panelMotion)
})

test('the material shell shares its flight while content keeps independent viewport coordinates', () => {
  const View = loadView('FolderModalView')
  const tree = nodes(View(folderModalProps()))
  const dialog = tree.find(node => node.props.role === 'dialog')
  assert.ok(dialog)
  assert.equal(dialog.props.layoutId, undefined)

  const contents = nodes(dialog.props.children)
  const panel = contents.find(node => node.props.className?.includes('launchpad-folder-panel'))
  assert.ok(panel)
  assert.equal(panel.props.layoutId, undefined)
  const shell = contents.find(node => node.props.className?.includes('launchpad-folder-shell'))
  assert.equal(shell.props.className, visualPolicy.FOLDER_MODAL_SHELL_CLASS)
  assert.equal(shell.props.children.props.className, visualPolicy.FOLDER_MODAL_MATERIAL_CLASS)
  assert.equal(shell.props.layoutId, visualPolicy.getFolderSharedLayoutId('a'))
  assert.equal(shell.props.layoutCrossfade, false)
  assert.match(shell.props.className, /\bz-0\b/)
  const exitContent = contents.find(node => node.props['data-folder-exit-content'])
  assert.match(exitContent.props.className, /\brelative\b/)
  assert.match(exitContent.props.className, /\bz-10\b/)
  assert.equal(shell.props.transition, visualPolicy.FOLDER_SHARED_LAYOUT_TRANSITION)
  assert.ok(!nodes(shell).some(node => node.type === 'icon'))
  assert.ok(nodes(panel).some(node => node.type === 'icon'))
  assert.ok(contents.some(node => node.props['aria-label'] === '关闭文件夹'))
  assert.equal(tree.filter(node => node.props.layoutId === shell.props.layoutId).length, 1)
})

test('folder blur stays outside presence and animates numeric values from the click state', () => {
  const View = loadView('FolderModalView')
  const props = folderModalProps()
  for (const openFolder of [null, props.openFolder, null]) {
    const tree = View({ ...props, openFolder })
    const [backdrop, presence] = tree.props.children
    assert.match(backdrop.props.className, /launchpad-overlay-backdrop/)
    assert.equal(backdrop.props.initial['--folder-backdrop-blur'], '0px')
    assert.equal(backdrop.props.animate['--folder-backdrop-blur'], openFolder ? '18px' : '0px')
    assert.ok(backdrop.props.transition.duration > 0)
    assert.equal(backdrop.props.transition.delay, undefined)
    assert.equal(presence.type, 'presence')
  }
})

test('a launch-only folder shares the folder material and opens without a source tile', () => {
  const View = loadView('FolderModalView')
  const props = folderModalProps('hidden-icons')
  const ordinary = View(props)
  const hidden = View({ ...props, launchOnly: true })
  const material = tree =>
    nodes(tree).find(node => node.props.className?.includes('launchpad-material-surface'))
  assert.equal(material(hidden).props.className, material(ordinary).props.className)
  assert.deepEqual(hidden.props.children[0].props.animate, ordinary.props.children[0].props.animate)
  const panel = nodes(hidden).find(node => node.props.className?.includes('launchpad-folder-panel'))
  assert.equal(panel.props['data-folder-motion'], 'open')
})

test('exiting folder immediately releases mouse and keyboard input and can reverse', () => {
  const View = loadView('FolderModalView')
  try {
    for (const present of [true, false, true]) {
      folderPresent = present
      const modal = nodes(View(folderModalProps())).find(node => node.props['data-folder-modal'])
      assert.equal(modal.props.inert, !present)
      assert.equal(modal.props.style.pointerEvents, present ? 'auto' : 'none')
      assert.equal(modal.props.animate?.opacity, undefined)
      assert.equal(modal.props.exit?.opacity, undefined)
      const content = nodes(modal).find(node => node.props['data-folder-exit-content'])
      assert.equal(
        content.props.style.opacity,
        undefined,
        'a hidden ancestor must not suppress shared artwork'
      )
    }
  } finally {
    folderPresent = true
  }
})

test('panel scroll phase follows layout completion, interruption and reduced motion', () => {
  const View = loadView('FolderModalView')
  const dialog = nodes(View(folderModalProps())).find(node => node.props.role === 'dialog')
  const panel = dialog.props.children[1]
  const originalUseState = react.useState
  let settled = false
  react.useState = () => [
    settled,
    value => {
      settled = value
    },
  ]
  try {
    const render = () => panel.type(panel.props)
    assert.equal(render().props['data-folder-motion'], 'opening')
    const shell = render().props.children[0]
    shell.props.onLayoutAnimationComplete()
    assert.equal(render().props['data-folder-motion'], 'open')
    shell.props.onLayoutAnimationStart()
    assert.equal(render().props['data-folder-motion'], 'opening')
    folderPresent = false
    assert.equal(render().props['data-folder-motion'], 'closing')
    assert.equal(render().props.children[1].props.style.opacity, undefined)
    folderPresent = true
    reducedMotion = true
    assert.equal(render().props['data-folder-motion'], 'open')
  } finally {
    folderPresent = true
    reducedMotion = false
    react.useState = originalUseState
  }
})

test('folder opening gives the projected shell a numeric corner radius at its first frame', () => {
  const View = loadView('FolderModalView')
  const tree = nodes(View(folderModalProps()))
  const panel = tree.find(node => node.props.className?.includes('launchpad-folder-panel'))
  const shell = tree.find(node => node.props.className?.includes('launchpad-folder-shell'))

  assert.equal(panel.props['data-folder-motion'], 'opening')
  assert.equal(panel.props.style.borderRadius, 48)
  assert.equal(shell.props.style.borderRadius, 48)
  assert.equal(shell.props.className.includes('rounded-[inherit]'), true)
  assert.equal(shell.props.className.includes('overflow-hidden'), true)
})

test('closing folders paint the material and clip tall content to the same projected return bounds', t => {
  const View = loadView('FolderModalView')
  const dialog = nodes(View(folderModalProps())).find(node => node.props.role === 'dialog')
  const panel = dialog.props.children[1]
  const motion = modules['framer-motion']
  let layoutEffect, afterRender
  t.mock.method(react, 'useLayoutEffect', callback => {
    layoutEffect = callback
  })
  motion.frame = {
    postRender: callback => {
      afterRender = callback
    },
  }
  motion.cancelFrame = callback => {
    if (afterRender === callback) afterRender = undefined
  }
  folderPresent = false
  t.after(() => {
    folderPresent = true
    delete motion.frame
    delete motion.cancelFrame
  })
  for (const scrollable of [false, true]) {
    const [shell, content, surface] = panel.type({
      ...panel.props,
      clipContentDuringMotion: scrollable,
    }).props.children
    assert.equal(shell.props.children, null)
    assert.match(surface.props.children[0].props.className, /folder-return-material/)
    const box = { left: 200, width: 600, top: 100, bottom: 572, height: 472 }
    let bounds = box
    const properties = () => {
      const values = new Map()
      return {
        values,
        setProperty: values.set.bind(values),
        removeProperty: values.delete.bind(values),
      }
    }
    const tileStyle = properties()
    const dialogStyle = properties()
    const material = { cloneNode: () => ({ remove: noop }) }
    const materialHost = {
      style: {},
      appendChild(node) {
        node.parentNode = this
      },
    }
    surface.props.children[0].props.ref.current = materialHost
    const destination = {
      querySelector: () => material,
      dataset: { folderReturnShell: panel.props.layoutId },
      isConnected: true,
      parentElement: { style: tileStyle },
      offsetWidth: 64,
      offsetHeight: 64,
      ownerDocument: {
        defaultView: {
          getComputedStyle: () => ({ transform: bounds.width === 64 ? 'none' : 'matrix' }),
          DOMMatrixReadOnly: class {
            a = bounds.width / 64
            d = bounds.height / 64
            e = 0
            f = 0
          },
        },
      },
      getBoundingClientRect: () => bounds,
    }
    shell.props.ref.current = {
      getBoundingClientRect: () => box, // The outgoing Motion node can stop updating.
      parentElement: {
        closest: selector =>
          selector === '[role="dialog"]'
            ? { style: dialogStyle }
            : { querySelectorAll: () => [destination] },
        getBoundingClientRect: () => box,
        offsetWidth: 600,
        offsetHeight: 472,
      },
    }
    const layer = { style: {}, offsetHeight: 472, getBoundingClientRect: () => box }
    const style = {}
    surface.props.ref.current = { style }
    content.props.ref.current = layer
    const cleanup = layoutEffect()
    assert.equal(style.height, '472px')
    assert.equal(tileStyle.values.get('--folder-return-visibility'), 'hidden')
    for (const [left, width, top, height] of [
      [140, 380, 150, 260],
      [30, 64, 190, 64],
    ]) {
      bounds = { left, width, top, height, bottom: top + height }
      afterRender()
      assert.equal(style.transform, `translate(${left - box.left}px, ${top - box.top}px)`)
      assert.equal(style.width, `${width}px`)
      assert.equal(style.height, `${height}px`)
      assert.equal(
        layer.style.clipPath,
        scrollable
          ? `inset(${top - box.top}px -100vw ${box.bottom - bounds.bottom}px -100vw)`
          : undefined
      )
    }
    assert.equal(tileStyle.values.has('--folder-return-visibility'), false)
    assert.equal(dialogStyle.values.get('opacity'), '0')
    cleanup()
    assert.equal(tileStyle.values.size, 0)
    assert.equal(dialogStyle.values.size, 0)
    assert.equal(afterRender, undefined)
    assert.equal(layer.style.clipPath, '')
  }
})

test('the title moves by position while the close control flies to its own destination', () => {
  const View = loadView('FolderModalView')
  const tree = nodes(View(folderModalProps()))
  assert.ok(!tree.some(node => node.props['aria-label'] === '管理隐藏图标'))
  const title = tree.find(node => node.props['data-folder-modal-header'])
  assert.equal(title.props.layoutId, visualPolicy.getFolderHeaderSharedLayoutId('a'))
  assert.equal(title.props.layout, undefined)
  assert.equal(title.props.layoutCrossfade, true)
  assert.equal(title.props.transition, visualPolicy.FOLDER_SHARED_LAYOUT_TRANSITION)
  assert.equal(title.props.transition.type, 'spring')
  assert.equal(title.props.transition.duration, 0.5)
  assert.equal(title.props.transition.bounce, 0.08)
  assert.equal(title.props.transition.stiffness, undefined)
  assert.match(title.props.className, /w-\[240px\]/)
  const close = tree.find(node => node.props['aria-label'] === '关闭文件夹')
  assert.equal(close.props.layoutId, visualPolicy.getFolderCloseSharedLayoutId('a'))
  assert.equal(close.props.layout, 'position')
  assert.equal(close.props.layoutCrossfade, true)
  assert.match(close.props.className, /\bh-8\b/)
  assert.match(close.props.className, /\bw-8\b/)
  const scroll = tree.find(node => node.props.className?.includes('folder-modal-scroll'))
  assert.equal(scroll.props.layoutScroll, true)
  assert.match(scroll.props.className, /overflow-x-hidden/)
})

for (const action of ['Enter', 'Escape', 'blur']) {
  test(`folder rename via ${action} keeps the shared header in place until close`, context => {
    const View = loadView('FolderModalView')
    const props = folderModalProps()
    const folder = props.openFolder
    const renames = []
    props.onRenameFolder = (id, name) => {
      renames.push({ id, name })
      props.openFolder = { ...folder, name }
    }
    props.onClose = () => {
      props.openFolder = null
    }

    const hooks = []
    let hookIndex = 0
    context.mock.method(react, 'useRef', initial => {
      hooks[hookIndex] ??= { current: initial }
      return hooks[hookIndex++]
    })
    context.mock.method(react, 'useState', initial => {
      hooks[hookIndex] ??= { value: initial }
      const state = hooks[hookIndex++]
      const setState = value => {
        state.value = value
      }
      return [state.value, setState]
    })
    let headerKey
    const render = () => {
      hookIndex = 0
      const view = View(props)
      const modal = view.props.children[1].props.children
      if (!props.openFolder) return modal
      assert.equal(modal.key, folder.id)
      const tree = nodes(view)
      const dialog = tree.find(node => node.props.role === 'dialog')
      const [header, close] = dialog.props.children[0].props.children.filter(Boolean)
      assert.equal(header.type, 'motion-span')
      if (headerKey === undefined) headerKey = header.key
      assert.equal(header.key, headerKey)
      assert.match(header.props.className, /\bh-8\b/)
      assert.match(header.props.className, /w-\[240px\]/)
      assert.equal(header.props.layoutId, visualPolicy.getFolderHeaderSharedLayoutId(folder.id))
      assert.equal(header.props.transition, visualPolicy.FOLDER_SHARED_LAYOUT_TRANSITION)
      const shell = tree.find(node => node.props.className?.includes('launchpad-folder-shell'))
      assert.equal(shell.props.layoutId, visualPolicy.getFolderSharedLayoutId(folder.id))
      return { control: header.props.children, close }
    }

    props.openFolder = null
    assert.equal(render(), null)
    props.openFolder = folder
    render().control.props.onClick()
    const input = render().control
    assert.equal(input.type, 'input')
    assert.match(input.props.className, /\bpointer-events-auto\b/)
    assert.equal(input.props.value, folder.name)
    input.props.onChange({ target: { value: '  Utilities  ' } })
    const draft = render().control
    assert.equal(draft.props.value, '  Utilities  ')
    if (action !== 'blur') {
      const event = { key: action, nativeEvent: {}, preventDefault: noop, stopPropagation: noop }
      if (action === 'Enter') {
        draft.props.onKeyDown({ ...event, nativeEvent: { isComposing: true } })
        assert.equal(render().control.type, 'input')
        assert.deepEqual(renames, [])
      }
      const stop = context.mock.method(event, 'stopPropagation')
      draft.props.onKeyDown(event)
      assert.equal(stop.mock.callCount(), 1)
      assert.equal(render().control.type, 'button')
    }
    draft.props.onBlur()
    const { control, close } = render()
    const cancelled = action === 'Escape'
    assert.deepEqual(renames, cancelled ? [] : [{ id: folder.id, name: 'Utilities' }])
    assert.equal(control.props.children, cancelled ? folder.name : 'Utilities')
    close.props.onClick({ stopPropagation: noop })
    assert.equal(render(), null)
  })
}

test('old panel cleanup cannot clear a newer panel ref during parallel folder transitions', () => {
  const View = loadView('FolderModalView')
  const props = folderModalProps('a')
  const panel = tree =>
    nodes(tree).find(node => node.props.className?.includes('launchpad-folder-panel'))
  const oldPanel = panel(View(props))
  const oldNode = { folder: 'a' }
  const cleanupOld = oldPanel.props.ref(oldNode)
  const nextPanel = panel(View({ ...props, openFolder: { ...props.openFolder, id: 'b' } }))
  const nextNode = { folder: 'b' }
  const cleanupNext = nextPanel.props.ref(nextNode)
  cleanupOld()
  assert.equal(props.folderPanelRef.current, nextNode)
  cleanupNext()
  assert.equal(props.folderPanelRef.current, null)
})

test('widget preview keeps its normal fill opacity while disabling resize controls', () => {
  const View = loadView('WidgetTile')
  const props = {
    widget,
    span: { cols: 2, rows: 2 },
    slotWidth: 96,
    slotHeight: 110,
    gridGap: 8,
    onResize: noop,
  }
  const normal = View(props)
  const preview = View({ ...props, onResize: undefined })
  assert.equal(preview.props.className, normal.props.className)
  assert.equal(preview.props.style.opacity, normal.props.style.opacity)
  assert.ok(nodes(normal).some(node => node.type === 'button'))
  assert.ok(!nodes(preview).some(node => node.type === 'button'))
})
