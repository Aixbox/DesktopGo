import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import postcss from 'postcss'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')

function load(file, modules, globals) {
  const exports = {}
  const { outputText } = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  })
  runInNewContext(outputText, { exports, require: name => modules[name], ...globals })
  return exports
}

function containsElement(tree, type) {
  if (Array.isArray(tree)) return tree.some(child => containsElement(child, type))
  return !!tree && (tree.type === type || containsElement(tree.props?.children, type))
}

test('only the resizable windows mount handles and have permission to start a resize', () => {
  const capability = JSON.parse(read('../../../src-tauri/capabilities/window-resize.json'))
  assert.deepEqual(capability.windows.toSorted(), ['ai', 'settings', 'wallpaper-viewer'])
  assert.deepEqual(capability.permissions, ['core:window:allow-start-resize-dragging'])
  const location = { search: '' }
  const handles = Symbol('resize handles')
  const { default: App } = load(
    '../../App.tsx',
    {
      react: { lazy: () => 'page', useEffect() {}, Suspense: 'suspense' },
      'react/jsx-runtime': jsx,
      './components/ui/WindowResizeHandles': { WindowResizeHandles: handles },
      './components/ui/app-error-boundary': { AppErrorBoundary: 'boundary' },
      './components/ui/toast': { ToastProvider: 'toast' },
      './components/Launchpad': { Launchpad: 'main' },
      './lib/i18n/I18nProvider': { I18nProvider: 'i18n' },
    },
    { URLSearchParams, window: { location } }
  )
  for (const page of ['', 'main', ...capability.windows]) {
    location.search = page ? `?page=${page}` : ''
    assert.equal(containsElement(App(), handles), capability.windows.includes(page))
  }
})

test('each visible edge and corner starts its matching native resize only on primary press', () => {
  const directions = []
  const body = {}
  const { WindowResizeHandles } = load(
    './WindowResizeHandles.tsx',
    {
      'react/jsx-runtime': jsx,
      'react-dom': { createPortal: (layer, container) => ({ layer, container }) },
      '@tauri-apps/api/window': {
        getCurrentWindow: () => ({
          startResizeDragging: async direction => directions.push(direction),
        }),
      },
    },
    { document: { body } }
  )
  const { container, layer } = WindowResizeHandles()
  assert.equal(container, body)
  assert.match(layer.props.className, /pointer-events-none/)
  const cursors = {
    North: 'ns',
    South: 'ns',
    East: 'ew',
    West: 'ew',
    NorthWest: 'nwse',
    SouthEast: 'nwse',
    NorthEast: 'nesw',
    SouthWest: 'nesw',
  }
  for (const { key, props } of layer.props.children) {
    assert.ok(props.className.includes(`cursor-${cursors[key]}-resize`))
    props.onPointerDown({ button: 2, isPrimary: true })
    props.onPointerDown({ button: 0, isPrimary: false })
    props.onPointerDown({ button: 0, isPrimary: true, preventDefault() {} })
    assert.equal(directions.at(-1), key)
  }
  assert.deepEqual(directions.sort(), Object.keys(cursors).sort())
})

test('resize targets follow the visible edge and disappear with the expanded frame', () => {
  const sheet = postcss.parse(read('../../styles/window-frame.css'))
  const handles = sheet.nodes.find(rule => rule.selector === '.window-resize-handles')
  for (const prop of ['--resize-edge', '--resize-corner']) {
    const value = handles.nodes.find(node => node.prop === prop).value
    assert.match(value, /^calc\(var\(--window-shadow-inset\) \+ [1-9]\d*px\)$/)
  }
  const expanded = sheet.nodes.find(rule => rule.selector?.startsWith(':root:has('))
  for (const shell of ['settings-shell', 'wallpaper-viewer-shell']) {
    assert.ok(expanded.selector.includes(`.${shell}[data-window-expanded='true']`))
  }
  const hidden = expanded.nodes.find(node => node.selector === '.window-resize-handles')
  assert.ok(hidden.nodes.some(node => node.prop === 'display' && node.value === 'none'))
})
