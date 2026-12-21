import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

function load(path, modules = {}) {
  const url = new URL(path, import.meta.url)
  const require = createRequire(url)
  const exports = {}
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  })
  runInNewContext(outputText, {
    exports,
    window: { setTimeout },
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

test('one sidebar surface surrounds the scroll area and preserves group navigation and drops', () => {
  const { ScrollableGroupNavigation } = load('../icon-grid/views/ScrollableGroupNavigation.tsx', {
    '../../../lib/i18n': i18n,
    '../model': {},
    '../../ui/context-menu': menu,
    '../../ui/input': {},
    react: {
      useRef: current => ({ current }),
      useMemo: compute => compute(),
      useEffect() {},
      useState: initial => [initial, () => {}],
    },
    '@dnd-kit/core': { DndContext: 'dnd', useSensor() {}, useSensors() {} },
    '@dnd-kit/sortable': { SortableContext: 'sortable', useSortable: () => ({}) },
  })
  for (const sidebarCompact of [false, true]) {
    const calls = []
    const tree = ScrollableGroupNavigation({
      sidebarCompact,
      sections: ['a', 'b'].map((groupId, index) => ({
        index,
        groupId,
        previewItems: [],
        itemCount: 0,
      })),
      currentPage: 0,
      dragHoveredGroupId: 'b',
      containerRef: { current: { scrollTo: options => calls.push({ ...options }) } },
      onActivePageChange: page => calls.push(page),
      onReorderGroup: (from, to) => calls.push([from, to]),
    })
    const nodes = findAll(tree, () => true)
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
    assert.equal(first.children.props['aria-current'], 'page')
    assert.match(first.className, /scroll-grid-group-active/)
    assert.match(second.className, /scroll-grid-group-drop-target/)
    second.children.props.onClick()
    const dnd = nodes.find(props => props.onDragEnd)
    dnd.onDragStart({ active: { id: 'a' } })
    dnd.onDragEnd({ active: { id: 'a' }, over: { id: 'b' } })
    assert.deepEqual(calls, [1, { top: 0, behavior: 'smooth' }, [0, 1]])
  }
})
