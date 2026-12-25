import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as hotseat from '../domain/hotseatLayout.ts'
import * as metrics from './iconTileMetrics.ts'
import * as folderVisualPolicy from './folderVisualPolicy.ts'
import { DOCK_GAP, getDockButtonSize } from '../domain/dock.ts'

const require = createRequire(import.meta.url)
function loadDock() {
  const modules = {
    'react/jsx-runtime': require('react/jsx-runtime'),
    react: {
      useRef: value => ({ current: value }),
      useState: value => [value, () => {}],
      useCallback: fn => fn,
      useEffect() {},
      useLayoutEffect() {},
    },
    'lucide-react': { Check: 'check' },
    'framer-motion': { motion: { div: 'motion-div' }, useReducedMotion: () => false },
    '@/lib/i18n': { useI18n() {}, translate: value => value },
    '../../ai/preview/entry': {},
    '@/stores/iconStore': { useIconStore: () => ({}) },
    '@/components/icons/IconContextMenu': { IconContextMenu: 'menu' },
    '@/components/launchpad/useRunningAppStates': {
      useRunningAppState: id => ({ a: 'foreground', b: 'background' })[id],
    },
    '@/components/launchpad/RunningAppIndicator': { RunningAppIndicator: 'app-indicator' },
    '../../../lib/i18n': { translate: value => value },
    '../../icons/FocusedItemMenu': { FocusedItemMenu: 'folder-menu' },
    '../../ui/menu': { MenuItem: 'menu-item' },
    '../domain/dock': { DOCK_GAP, getDockButtonSize },
    './folderVisualPolicy': folderVisualPolicy,
    './FolderVisuals': { FolderIconVisual: 'folder' },
    './DockFolderCreatePreview': { DockFolderCreatePreview: 'preview' },
    './iconTileMetrics': metrics,
    './WidgetTile': { WidgetTile: 'widget' },
    '../domain/hotseatLayout': hotseat,
    '../hooks/useDocumentDirection': { useDocumentDirection: () => 'ltr' },
    '../hooks/useDockReorderAnimation': { useDockReorderAnimation() {} },
  }
  function load(name) {
    const source = readFileSync(new URL(`${name}.tsx`, import.meta.url), 'utf8')
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText
    const exports = {}
    runInNewContext(code, {
      exports,
      require: name => {
        assert.ok(name in modules, name)
        return modules[name]
      },
    })
    return exports
  }
  modules['./DockAppButton'] = load('./DockAppButton')
  modules['./IconSelectionBadge'] = load('./IconSelectionBadge')
  modules['./DockFolderContextMenu'] = load('./DockFolderContextMenu')
  return { ...load('./DockBar'), ...modules['./DockAppButton'], ...modules['./IconSelectionBadge'] }
}
function find(node, predicate, found = []) {
  if (!node || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    node.forEach(child => find(child, predicate, found))
    return found
  }
  if (predicate(node)) found.push(node)
  find(node.props?.children, predicate, found)
  return found
}
test('Dock folder glass returns without a crossfade or a translucent parent', () => {
  const { DockBar } = loadDock()
  const folder = { kind: 'folder', id: 'tools', name: 'Tools', children: [] }
  const other = { ...folder, id: 'docs', name: 'Docs' }
  const tree = DockBar({
    displaySlots: ['folder:tools', 'folder:docs'],
    itemById: new Map([
      ['folder:tools', folder],
      ['folder:docs', other],
    ]),
    activeFolderSharedLayoutIds: new Set([folder.id]),
    openFolderId: null,
    iconImageSize: 48,
    iconTileWidth: 100,
    iconTileHeight: 120,
    dragPointerRef: { current: null },
  })
  const menus = find(tree, node => node.props?.onRemove && node.props?.onOpen).map(
    node => node.type(node.props).props
  )
  assert.deepEqual(
    menus.map(menu => [menu.label, menu.disabled, menu.deferOpen]),
    [
      ['Tools', false, true],
      ['Docs', false, false],
    ]
  )
  const [wrapper] = find(tree, node =>
    node.props?.className?.includes('--folder-return-visibility')
  )
  assert.equal(wrapper.props.style.opacity, undefined)
  const [shell] = find(wrapper, node => node.props?.['data-folder-return-shell'])
  assert.equal(shell.props.layoutCrossfade, false)
  assert.equal(find(shell, node => node.props?.['data-folder-tile-material']).length, 1)
})

test('Dock folder hover keeps the insertion slot and item keys while hiding only the empty-slot indicator', () => {
  const { DockBar: Dock, DockAppButton, IconSelectionBadge } = loadDock()
  const items = ['a', 'b', 'c'].map(id => ({
    kind: 'icon',
    key: id,
    icon: { id, path: id, name: id },
  }))
  const props = {
    displaySlots: ['a', null, 'b', 'c'],
    dockPreviewIndex: 1,
    dragContext: 'dock',
    dragFolderPreviewTargetId: null,
    folderPreviewFreezeTargetId: null,
    folderCreateTransitionTargetId: null,
    itemById: new Map(items.map(item => [item.key, item])),
    iconImageSize: 48,
    iconTileWidth: 100,
    iconTileHeight: 120,
    selectedSet: new Set(),
    selectionMode: false,
    dragPointerRef: { current: null },
  }
  const insert = Dock(props)
  const merge = Dock({ ...props, dragFolderPreviewTargetId: 'b' })
  const back = Dock(props)
  const slots = tree => find(tree, node => node.props?.['data-dock-slot'] !== undefined)
  for (const tree of [insert, merge, back]) {
    assert.equal(tree.props['data-hotseat-count'], 4)
    assert.deepEqual(
      slots(tree).map(node => node.key),
      ['a', 'dock-empty-1', 'b', 'c']
    )
  }
  assert.match(slots(insert)[1].props.children.props.className, /opacity-100/)
  assert.match(slots(merge)[1].props.children.props.className, /opacity-0/)
  assert.match(slots(back)[1].props.children.props.className, /opacity-100/)
  const renderApps = tree =>
    find(tree, node => node.type === DockAppButton).map(node => node.type(node.props))
  const marks = tree => find(renderApps(tree), node => node.type === 'app-indicator')
  assert.deepEqual(
    renderApps(insert).map(node => node.props['aria-description']),
    ['前台运行', '运行中', undefined]
  )
  assert.deepEqual(
    marks(insert).map(node => node.props.state),
    ['foreground', 'background']
  )
  assert.deepEqual(
    marks(merge).map(node => node.props.state),
    ['foreground']
  )
  assert.equal(marks(insert)[0].props.style.top, 'calc(100% + 2px)')
  const badges = tree => find(renderApps(tree), node => node.type === IconSelectionBadge)
  assert.equal(badges(insert).length, 0)
  const selecting = Dock({ ...props, selectionMode: true, selectedSet: new Set(['b']) })
  assert.deepEqual(
    badges(selecting).map(node => {
      const badge = node.type(node.props)
      assert.equal(badge.props['data-icon-selection-badge'], true)
      assert.equal(badge.props.layoutId, undefined)
      return Boolean(badge.props.children)
    }),
    [false, true, false]
  )
})
