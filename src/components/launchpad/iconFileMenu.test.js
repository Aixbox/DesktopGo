import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as gestures from '../../lib/iconContextMenu.ts'

const menu = new Proxy({}, { get: (_, name) => name })
const react = {
  useState: value => [value, () => {}],
  useRef: current => ({ current }),
  useCallback: callback => callback,
  useEffect() {},
}
function load(path, mocks) {
  const url = new URL(path, import.meta.url)
  const require = createRequire(url)
  const exports = {}
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  })
  runInNewContext(outputText, {
    exports,
    require: name => mocks[name] ?? require(name),
  })
  return exports
}

function setup() {
  const calls = []
  const notices = []
  const state = {
    icons: [{ id: 'old' }],
    iconContextMenuMode: 'custom',
    invalidIcons: {},
    showShellContextMenu: (icon, label) => calls.push(['native', icon.id, label]),
  }
  const useIconStore = () => state
  useIconStore.getState = () => state
  const modules = {
    react,
    '@/lib/iconContextMenu': gestures,
    '@/lib/i18n': {
      translate: (key, values) => (values ? Object.values(values).join('/') : key),
    },
    '@/lib/settingsStore': { getSetting: () => assert.fail('must not read move settings') },
    '../ai/preview/entry': {},
    './manualDeletion': {},
    '@/stores/iconStore': { useIconStore, buildIconSelectionKey: icon => icon.id },
    '@tauri-apps/plugin-opener': {
      revealItemInDir: async path => {
        calls.push(['reveal', path])
        if (state.failure) throw state.failure
      },
    },
    '@/components/ui/menu': menu,
    '@/components/ui/context-menu': menu,
    '@/components/ui/toast': {
      useToast: () => ({
        info: message => notices.push(['info', message]),
        success: message => notices.push(['success', message]),
        error: message => notices.push(['error', message]),
      }),
    },
    '@tauri-apps/api/core': {
      invoke: async (command, args) => {
        calls.push([command, args && { ...args }])
        if (state.failure) throw state.failure
        return state.result
      },
    },
    './FocusedItemMenu': menu,
    './IconDragOutMenuItem': menu,
    './useIconDragOutEnabled': { useIconDragOutEnabled: () => false },
    '../icon-grid/views/GridItemSizeMenu': menu,
  }
  return { calls, notices, state, modules }
}

const icon = { id: 'doc', path: 'C:/library/doc.lnk', shell_path: 'C:/笔记.txt' }

test('both menu triggers stop native events exactly once and leave custom events to the menu', () => {
  const { state, calls, modules } = setup()
  const { IconContextMenu } = load('../icons/IconContextMenu.tsx', modules)
  const { FileResultContextMenu } = load('../search/FileResultContextMenu.tsx', modules)
  for (const mode of ['custom', 'system']) {
    state.iconContextMenuMode = mode
    const file = FileResultContextMenu({ item: { path: icon.shell_path } }).props.children[0]
    const search = IconContextMenu({ icon, variant: 'search' })
    for (const trigger of [file, search, IconContextMenu({ icon })]) {
      for (const key of ['ctrlKey', 'shiftKey', 'altKey', null]) {
        calls.length = 0
        const native = key ? mode === 'custom' : mode === 'system'
        trigger.props.onContextMenuCapture({
          ctrlKey: key === 'ctrlKey',
          shiftKey: key === 'shiftKey',
          altKey: key === 'altKey',
          preventDefault: () => calls.push('prevent'),
          stopPropagation: () => calls.push('stop'),
        })
        const expected =
          trigger === file
            ? ['show_shell_context_menu', { path: icon.shell_path, revealLabel: '打开所在文件夹' }]
            : ['native', icon.id, trigger === search ? '打开所在文件夹' : undefined]
        assert.deepEqual(calls, native ? ['prevent', 'stop', expected] : [])
      }
    }
  }
})

test('file and folder menus reveal the hit itself, never the parent or the selected row', async () => {
  const { calls, notices, modules, state } = setup()
  const { FileResultContextMenu } = load('../search/FileResultContextMenu.tsx', modules)
  const reveal = item => {
    const [trigger, content] = FileResultContextMenu({
      item,
      onOpen: () => assert.fail('reveal must not launch the item'),
    }).props.children
    trigger.props.onContextMenu({ stopPropagation: () => calls.push('stop') })
    assert.equal(content.props['data-search-floating-menu'], 'true')
    const actions = content.props.children
    return actions
      .type(actions.props)
      .props.children.find(child => child.props.children?.[1]?.props.children === '打开所在文件夹')
      .props
  }
  for (const item of [
    { path: 'C:/docs/笔记.txt', parent: 'C:/docs' },
    { path: 'C:/docs', parent: 'C:/', isFolder: true },
  ]) {
    const action = reveal(item)
    assert.equal(action.disabled, false)
    action.onSelect()
    assert.deepEqual(calls.splice(0), ['stop', ['reveal', item.path]])
  }
  for (const path of ['C:/', 'shell:AppsFolder\\test']) {
    const action = reveal({ path, parent: '' })
    assert.equal(action.disabled, true)
    action.onSelect()
    assert.deepEqual(calls.splice(0), ['stop'])
  }
  state.failure = 'missing'
  reveal({ path: 'D:/removed', parent: 'D:/' }).onSelect()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(notices, [['error', '打开所在文件夹失败']])
})

test('launchpad search shortcuts retain icon actions and reveal the validated entry by ID', () => {
  const { state, calls, modules } = setup()
  const { IconContextMenu } = load('../icons/IconContextMenu.tsx', modules)
  const actions = entry => {
    const menu = IconContextMenu({ icon: entry, variant: 'search' })
    const content = menu.props.children
    return content.type(content.props).props.children
  }
  const [open, reveal, copy] = actions(icon)
  assert.equal(open.props.children[1].props.children, '打开')
  assert.equal(copy.props.children[1].props.children, '复制')
  assert.equal(reveal.props.children[1].props.children, '打开所在文件夹')
  reveal.props.onSelect()
  assert.deepEqual(calls, [['icon_file_action', { id: icon.id, action: 'reveal' }]])
  state.iconContextMenuMode = 'system'
  const website = { ...icon, item_type: 'website' }
  IconContextMenu({ icon: website, variant: 'search' }).props.onContextMenuCapture({})
  assert.equal(actions(website)[1].props.disabled, true)
})

test('hidden entry always uses the local edit and reversible removal actions', async () => {
  const { state, calls, notices, modules } = setup()
  const { IconContextMenu } = load('../icons/IconContextMenu.tsx', modules)
  state.iconContextMenuMode = 'system'
  const entry = {
    id: 'desktopgo-hidden-icons',
    path: 'desktopgo://hidden-icons',
    hiddenEntry: true,
  }
  state.requestIconEdit = icon => calls.push(['edit', icon])
  state.launchApp = path => calls.push(['open', path])
  modules['@/lib/settingsStore'].setSetting = async (key, value) => {
    if (state.failure) throw state.failure
    calls.push([key, value])
  }
  const trigger = IconContextMenu({ icon: entry, resize: { size: '2x1' } })
  trigger.props.onContextMenuCapture({})
  const action = trigger.props.children
  const [open, edit, resize, separator, remove] = action.type(action.props).props.children
  assert.equal(edit.props.children[1], '编辑图标信息')
  assert.equal(resize.props.size, '2x1')
  assert.equal(separator.type, 'MenuSeparator')
  assert.equal(remove.props.children[1], '移除启动台入口')
  open.props.onSelect()
  edit.props.onSelect()
  state.failure = 'unavailable'
  await remove.props.onSelect()
  assert.deepEqual(notices, [['error', '设置保存失败，请稍后重试。']])
  state.failure = null
  await remove.props.onSelect()
  assert.deepEqual(calls, [
    ['open', entry.path],
    ['edit', entry],
    ['showHiddenIconsEntry', false],
  ])
})

test('copy and reveal send the icon ID and guard hidden, virtual and invalid entries', async () => {
  const { state, calls, notices, modules } = setup()
  const { IconContextMenu } = load('../icons/IconContextMenu.tsx', modules)
  const actions = item => {
    const action = IconContextMenu({ icon: item }).props.children
    const tree = typeof action.type === 'function' ? action.type(action.props) : action
    return tree.props.children.filter(child =>
      ['复制', '打开图标所在位置'].includes(child?.props?.children?.[1]?.props?.children)
    )
  }
  const [reveal, copy] = actions(icon)
  assert.equal(reveal.props.disabled, false)
  assert.equal(copy.props.disabled, false)
  reveal.props.onSelect()
  copy.props.onSelect()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [
    ['icon_file_action', { id: icon.id, action: 'reveal' }],
    ['icon_file_action', { id: icon.id, action: 'copy' }],
  ])
  assert.deepEqual(notices, [['success', '已复制']])
  assert.equal(actions({ ...icon, hiddenEntry: true }).length, 0)
  state.invalidIcons.missing = {}
  for (const entry of [{ id: 'missing' }, { item_type: 'website' }, { shell_path: '::{GUID}' }]) {
    for (const action of actions({ ...icon, ...entry })) {
      assert.equal(action.props.disabled, true)
      action.props.onSelect()
    }
  }
  assert.equal(calls.length, 2)
})

test('paste imports only on selection, refreshes and places new icons even on partial success', async () => {
  const { calls, notices, state, modules } = setup()
  const placements = []
  const { LaunchpadContextMenuContent } = load('./LaunchpadContextMenuContent.tsx', modules)
  const { useLaunchpadIconImportController } = load('./useLaunchpadIconImportController.ts', {
    ...modules,
    react: {
      ...react,
      useState: initial => [
        initial,
        value => {
          if (value?.iconKeys) placements.push(Array.from(value.iconKeys))
        },
      ],
    },
    '@/lib/iconManager': {},
    '../icons/iconEdit': {},
    './droppedFileMove': {},
  })
  const controller = useLaunchpadIconImportController({
    icons: state.icons,
    fetchIcons: async () => {
      calls.push('refresh')
      state.icons = [...state.icons, { id: 'file' }, { id: 'folder' }]
    },
  })
  const paste = disabled =>
    LaunchpadContextMenuContent({
      addIconDisabled: disabled,
      onPaste: controller.handlePasteFiles,
    }).props.children.find(child => child.props.children?.[1] === '粘贴').props
  assert.equal(paste(true).disabled, true)
  const { onSelect } = paste(false)
  assert.deepEqual(calls, [])
  state.result = { imported_count: 2, duplicate_count: 1, invalid_count: 1 }
  await onSelect()
  assert.deepEqual(calls, [['paste_icon_files', undefined], 'refresh'])
  assert.deepEqual(placements, [['file', 'folder']])
  assert.deepEqual(notices.pop(), ['error', '2/1/1'])
  state.result = { imported_count: 0, duplicate_count: 1, invalid_count: 0 }
  await onSelect()
  assert.deepEqual(notices.pop(), ['info', '0/1/0'])
  state.result.duplicate_count = 0
  await onSelect()
  assert.deepEqual(notices.pop(), ['info', '剪贴板中没有可粘贴的文件或文件夹。'])
  state.failure = 'clipboard_busy'
  await onSelect()
  assert.deepEqual(notices.pop(), ['error', '剪贴板正忙，请稍后重试。'])
  assert.equal(calls.filter(call => call === 'refresh').length, 1)
  assert.equal(placements.length, 1)
})
