import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsx from 'react/jsx-runtime'
import postcss from 'postcss'
import ts from 'typescript'
import * as visualPolicy from '../icon-grid/views/folderVisualPolicy.ts'
import { buildDrawerIndex, getAdjacentPopulatedDrawerGroup } from './drawerIndex.ts'

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./LaunchpadDrawer.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }
)
const readStyles = name =>
  postcss.parse(readFileSync(new URL('../../styles/' + name + '.css', import.meta.url), 'utf8'))
const drawerStyles = readStyles('globals')

function renderDrawer(icons = []) {
  const events = []
  const effects = []
  const store = {
    icons,
    customNames: { app: 'Zoom' },
    iconSize: 'medium',
    launchApp: async path => events.push(['launch', path]),
  }
  const modules = {
    react: {
      lazy: () => 'Icon',
      Suspense: 'Suspense',
      useId: () => 'title',
      useCallback: fn => fn,
      useMemo: fn => fn(),
      useLayoutEffect: fn => effects.push(fn),
      useRef: current => ({ current }),
      useState: value => [value, next => events.push(['current', next])],
    },
    'react/jsx-runtime': jsx,
    'lucide-react': { X: 'X' },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/toast': { useToast: () => ({}) },
    '@/lib/i18n': { translate: text => text, useI18n: () => ({ language: 'zh' }) },
    '@/stores/iconStore': { useIconStore: selector => selector(store) },
    '@/types': { ICON_SIZE_CONFIG: { medium: { columnWidth: 76 } } },
    '../icon-grid/views/folderVisualPolicy': visualPolicy,
    './drawerIndex': { buildDrawerIndex, getAdjacentPopulatedDrawerGroup },
  }
  const exports = {}
  class ResizeObserver {
    observe() {}
    disconnect() {
      events.push('disconnect')
    }
  }
  runInNewContext(outputText, { exports, ResizeObserver, require: name => modules[name] })
  const nodes = []
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node?.props) return
    if (typeof node.type === 'function') return visit(node.type(node.props))
    nodes.push(node)
    visit(node.props.children)
  }
  visit(exports.LaunchpadDrawer({ onClose: () => events.push('close') }))
  const byType = type => nodes.filter(node => node.type === type).map(node => node.props)
  return { events, effects, byType, nodes }
}

test('empty drawer exposes a modal, an empty state and disabled index; cancel and close dismiss it', () => {
  const { events, byType, nodes } = renderDrawer()
  const [dialog] = byType('dialog')
  const [close, ...letters] = byType('button')
  assert.equal(dialog['aria-modal'], 'true')
  assert.equal(dialog['aria-labelledby'], byType('h2')[0].id)
  assert.equal(byType('p')[0].children, '暂无可见图标')
  assert.equal(letters.map(button => button.children).join(''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#')
  assert.ok(letters.every(button => button.disabled))
  const indexPosition = nodes.findIndex(node => node.type === 'nav')
  const listPosition = nodes.findIndex(node => node.props.onScroll)
  assert.ok(indexPosition >= 0 && indexPosition < listPosition)
  assert.match(nodes[listPosition].props.className, /native-scroll-area/)
  assert.equal(close['aria-label'], '关闭抽屉')
  close.onClick()
  dialog.onCancel()
  assert.deepEqual(events, ['close', 'close'])
})

test('letter jumps focus the matching group, track scrolling and launch only the real icon', () => {
  const { events, effects, byType } = renderDrawer([
    { id: '1', path: 'app', name: 'Alias' },
    { id: '2', path: 'book', name: 'Book' },
  ])
  const [dialog] = byType('dialog')
  dialog.ref.current = { showModal: () => events.push('show'), close: () => events.push('dispose') }
  const list = byType('div').find(node => node.onScroll)
  const sections = byType('section').map((section, i) => ({
    dataset: { drawerGroup: section['data-drawer-group'] },
    offsetTop: i * 150,
    focus: options => events.push(['focus', section['data-drawer-group'], options.preventScroll]),
  }))
  list.ref.current = {
    children: sections,
    querySelectorAll: () => sections,
    querySelector: selector =>
      sections.find(node => selector === '[data-drawer-group="' + node.dataset.drawerGroup + '"]'),
  }
  const cleanups = effects.map(effect => effect())
  const z = byType('button').find(button => button.children === 'Z')
  assert.equal(z.disabled, false)
  z.onClick()
  assert.equal(list.ref.current.scrollTop, 150)
  list.ref.current.scrollTop = 0
  list.onScroll()
  const zoom = byType('Icon').find(tile => tile.displayName === 'Zoom')
  assert.equal(zoom.disableContextMenu, true)
  zoom.onActivate(zoom.icon)
  cleanups.forEach(cleanup => cleanup())
  assert.deepEqual(events, [
    'show',
    ['focus', 'Z', true],
    ['current', 'Z'],
    ['current', 'B'],
    'close',
    ['launch', 'app'],
    'dispose',
    'disconnect',
  ])
})

test('drawer scrollbar uses the panel palette with a quiet thumb and track', () => {
  const track = drawerStyles.nodes.find(
    node => node.selector === '.launchpad-drawer-scroll::-webkit-scrollbar-track'
  )
  const scroll = drawerStyles.nodes.find(node => node.selector === '.launchpad-drawer-scroll')
  const declaration = (rule, property) => rule.nodes.find(node => node.prop === property)?.value

  assert.equal(declaration(scroll, '--native-scrollbar-thumb-inset'), undefined)
  assert.equal(declaration(scroll, '--native-scrollbar-track'), undefined)
  assert.equal(
    declaration(scroll, 'scrollbar-color'),
    'var(--native-scrollbar-thumb-rest) transparent'
  )
  assert.equal(declaration(track, 'background'), 'transparent')
})

test('the scrim sits behind the drawer, outside the full-size material and its ancestors', () => {
  const { byType, nodes } = renderDrawer()
  const [dialog] = byType('dialog')
  assert.doesNotMatch(dialog.className, /launchpad-overlay-backdrop/)
  assert.match(dialog.className, /window-portal-overlay launchpad-drawer-overlay/)
  assert.match(dialog.className, /bg-transparent/)
  assert.ok(nodes.every(node => node.props['data-folder-modal'] === undefined))
  const [scrim, panel] = dialog.children
  assert.equal(scrim.props['aria-hidden'], 'true')
  assert.match(
    scrim.props.className,
    /launchpad-overlay-backdrop pointer-events-none absolute inset-0/
  )
  assert.match(panel.props.className, /launchpad-folder-panel relative z-0/)
  const [shell, content] = panel.props.children
  assert.equal(shell.props['aria-hidden'], 'true')
  assert.equal(shell.props.className, visualPolicy.FOLDER_MODAL_SHELL_CLASS)
  assert.match(content.props.className, /relative z-10/)
  const fills = byType('div').filter(node => node.className?.includes('launchpad-material-surface'))
  assert.equal(fills.length, 1)
  assert.equal(fills[0], shell.props.children.props)
  assert.equal(fills[0].className, visualPolicy.FOLDER_MODAL_MATERIAL_CLASS)
  for (const layer of [dialog, panel.props, shell.props]) {
    assert.doesNotMatch(layer.className, /backdrop-|clip-path|opacity-|launchpad-glass-panel/)
    assert.equal(layer.style, undefined)
  }
})

test('drawer ancestor rules preserve the backdrop and leave the tint on the material', () => {
  const ancestor = /\.(?:launchpad-drawer-overlay|launchpad-folder-panel|launchpad-folder-shell)\b/
  const allowed = {
    background: 'transparent',
    'background-color': 'transparent',
    'background-image': 'none',
    'backdrop-filter': 'none',
    '-webkit-backdrop-filter': 'none',
    filter: 'none',
    'clip-path': 'none',
    opacity: '1',
  }
  for (const sheet of [drawerStyles, readStyles('window-frame'), readStyles('folder-material')]) {
    sheet.walkRules(rule => {
      const targetsAncestor = rule.selectors.some(selector =>
        ancestor.test(selector.split(/\s+/).at(-1))
      )
      if (!targetsAncestor) return
      for (const { prop, value } of rule.nodes) {
        if (prop in allowed) assert.equal(value, allowed[prop], rule.selector + ' ' + prop)
      }
    })
  }
})

test('the drawer scrim keeps the open folder tint, blur and accessible overrides', () => {
  const selector = '.launchpad-bg .launchpad-overlay-backdrop'
  const value = (sheet, prop) =>
    sheet.nodes
      .filter(rule => rule.selectors?.includes(selector))
      .flatMap(rule => rule.nodes)
      .find(decl => decl.prop === prop)?.value
  assert.equal(
    value(drawerStyles, 'background'),
    'color-mix(in srgb, var(--background) 2%, transparent)'
  )
  const blur = value(drawerStyles, 'backdrop-filter')
  assert.match(blur, /blur\(var\(--folder-backdrop-blur, 0px\)\)/)
  assert.match(blur, /saturate\(var\(--folder-backdrop-saturation, 100%\)\)/)
  assert.equal(blur, value(drawerStyles, '-webkit-backdrop-filter'))
  const defaults = drawerStyles.nodes.find(
    node => node.selector === 'dialog.launchpad-drawer-overlay > .launchpad-overlay-backdrop'
  )
  assert.ok(defaults)
  assert.equal(defaults.nodes.find(node => node.prop === '--folder-backdrop-blur').value, '18px')
  assert.equal(
    defaults.nodes.find(node => node.prop === '--folder-backdrop-saturation').value,
    '135%'
  )
  for (const condition of ['(prefers-reduced-transparency: reduce)', '(forced-colors: active)']) {
    const media = drawerStyles.nodes.find(node => node.params === condition)
    assert.equal(value(media, 'backdrop-filter'), 'none')
    assert.equal(value(media, '-webkit-backdrop-filter'), 'none')
  }
})

test('only clicks outside the panel dismiss the drawer and Escape stays inside the dialog', () => {
  const { events, byType } = renderDrawer()
  const [dialog] = byType('dialog')
  const panel = byType('div').find(node => node.className?.includes('launchpad-folder-panel'))
  assert.ok(panel)
  const stopPropagation = () => events.push('stop')
  dialog.onClick({ currentTarget: dialog, target: panel, stopPropagation })
  dialog.onClick({ currentTarget: dialog, target: dialog, stopPropagation })
  dialog.onKeyDown({ key: 'Escape', stopPropagation })
  dialog.onCancel()
  assert.deepEqual(events, ['stop', 'stop', 'close', 'stop', 'close'])
})

test('index wheel moves to populated groups without scrolling the index itself', () => {
  const { events, byType } = renderDrawer([
    { id: 'a', path: 'a', name: 'Alpha' },
    { id: 'c', path: 'c', name: 'Charlie' },
  ])
  const nav = byType('nav')[0]
  const list = byType('div').find(node => node.onScroll)
  const sections = byType('section').map((section, index) => ({
    dataset: { drawerGroup: section['data-drawer-group'] },
    offsetTop: index * 120,
    focus: () => {},
  }))
  list.ref.current = {
    scrollTop: 0,
    querySelector: selector =>
      sections.find(node => selector === '[data-drawer-group="' + node.dataset.drawerGroup + '"]'),
  }
  const wheel = deltaY => {
    let prevented = false
    nav.onWheel({ deltaY, preventDefault: () => (prevented = true) })
    return prevented
  }

  assert.equal(nav.className.includes('overflow-y-auto'), false)
  assert.equal(wheel(1), true)
  assert.equal(list.ref.current.scrollTop, 120)
  assert.equal(wheel(1), false)
  assert.deepEqual(events.at(-1), ['current', 'C'])
  assert.equal(wheel(-1), true)
  assert.deepEqual(events.at(-1), ['current', 'A'])
  assert.equal(wheel(-1), false)
})
