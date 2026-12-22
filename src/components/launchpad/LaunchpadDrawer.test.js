import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsx from 'react/jsx-runtime'
import postcss from 'postcss'
import ts from 'typescript'
import { buildDrawerIndex } from './drawerIndex.ts'

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./LaunchpadDrawer.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }
)
const drawerStyles = postcss.parse(
  readFileSync(new URL('../../styles/globals.css', import.meta.url), 'utf8')
)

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
    './drawerIndex': { buildDrawerIndex },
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

  assert.equal(declaration(scroll, '--native-scrollbar-thumb-inset'), '0.35rem')
  assert.match(declaration(scroll, '--native-scrollbar-track'), /var\(--background\)/)
  assert.match(declaration(scroll, 'scrollbar-color'), /var\(--native-scrollbar-thumb-rest\)/)
  assert.equal(declaration(track, 'background'), 'var(--native-scrollbar-track)')
})
