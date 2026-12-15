import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import ts from 'typescript'
import * as appearancePolicy from '../../lib/appearancePolicy.ts'
import * as folderMaterialPolicy from '../../lib/folderMaterialPolicy.ts'
import * as themePolicy from '../../lib/themePolicy.ts'
import * as windowPersistent from '../../lib/windowPersistent.ts'

const require = createRequire(import.meta.url)

function renderModule(file, modules, globals = {}) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const dependencies = {
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/lib/i18n': { translate: text => text },
    ...modules,
  }
  runInNewContext(code.outputText, { exports, require: name => dependencies[name], ...globals })
  return exports
}

test('AI opens once in an independent webview and then restores the same window', async () => {
  const calls = []
  let instance
  class WebviewWindow {
    static async getByLabel(label) {
      assert.equal(label, 'ai')
      return instance
    }
    unminimize() {
      calls.push('restore')
    }
    show() {
      calls.push('show')
    }
  }
  const { useOpenAiWindow } = renderModule('./useOpenAiWindow.ts', {
    react: { useCallback: callback => callback, useRef: current => ({ current }) },
    '../ui/toast': { useToast: () => ({ error: assert.fail }) },
    '@tauri-apps/api/webviewWindow': { WebviewWindow },
    '@tauri-apps/api/core': {
      invoke(command, args) {
        if (command === 'create_ai_window') instance = new WebviewWindow()
        calls.push([command, args.title ?? args.label])
      },
    },
  })
  const open = useOpenAiWindow()
  await Promise.all([open(), open()])
  await open()
  assert.deepEqual(calls, [
    ['create_ai_window', 'DesktopGo · AI 智能整理'],
    'restore',
    'show',
    ['activate_window', 'ai'],
  ])
})

function windowAppearanceFixture(overrides) {
  const calls = []
  const reads = []
  const listeners = new Map()
  const colors = new Map()
  const classes = new Set()
  const root = {
    dataset: {},
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
    style: {
      setProperty: (key, value) => colors.set(key, value),
      removeProperty: key => colors.delete(key),
    },
  }
  const saved = {
    themeMode: 'dark',
    themeAccentColor: '#2563eb',
    selectedForegroundTone: 'white',
    folderMaterial: 'glass',
    ...overrides,
  }
  const settings = {
    getSetting: async key => {
      reads.push(key)
      return saved[key]
    },
  }
  const media = {
    matches: false,
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: name => listeners.delete(name),
  }
  const globals = {
    document: { documentElement: root },
    window: { matchMedia: () => media, dispatchEvent() {} },
    CustomEvent,
    console: { error: (...args) => calls.push(args[0]) },
  }
  const theme = renderModule(
    '../../lib/theme.ts',
    { '@/lib/settingsStore': settings, './themePolicy': themePolicy },
    globals
  )
  const appearance = renderModule(
    '../../lib/appearance.ts',
    {
      './settingsStore': settings,
      './appearancePolicy': appearancePolicy,
      './folderMaterialAppearance': renderModule(
        '../../lib/folderMaterialAppearance.ts',
        { './folderMaterialPolicy': folderMaterialPolicy },
        globals
      ),
    },
    globals
  )
  return {
    calls,
    reads,
    saved,
    media,
    colors,
    classes,
    root,
    listeners,
    theme,
    appearance,
    globals,
  }
}

function mountAiWindow(overrides = {}, isMaximized = false) {
  const fixture = windowAppearanceFixture(overrides)
  const { calls, classes, colors, listeners, theme, appearance, globals } = fixture
  const chat = {
    label: 'ai',
    show: async () => calls.push(['show', classes.has('dark'), colors.get('--primary')]),
    listen: async (name, callback) => {
      listeners.set(name, callback)
      return () => listeners.delete(name)
    },
    onFocusChanged: callback => chat.listen('focus', callback),
  }
  let dispose
  const { default: AiOrganizeWindow } = renderModule(
    './AiOrganizeWindow.tsx',
    {
      react: {
        useEffect: effect => (dispose = effect()),
        useRef: current => ({ current }),
        useState: initial => [initial, () => {}],
      },
      '@tauri-apps/api/window': { getCurrentWindow: () => chat },
      '@tauri-apps/api/core': { invoke: (command, args) => calls.push([command, args.label]) },
      '@/lib/appearance': appearance,
      '@/lib/i18n': { translate: text => text, useI18n() {} },
      '@/lib/theme': theme,
      '@/lib/windowPersistent': windowPersistent,
      '@/stores/iconStore': {
        useIconStore: () => ({
          hydrateSettings: async () => {},
          fetchIcons: () => new Promise(() => {}),
        }),
      },
      '../ui/useWindowFrame': { useWindowFrame: () => ({ isMaximized }) },
      '../ui/WindowTitlebar': { WindowTitlebar: 'header' },
    },
    globals
  )
  const tree = AiOrganizeWindow()
  return {
    ...fixture,
    tree,
    dispose,
    notify: (payload = {}) =>
      listeners.get(windowPersistent.MAIN_WINDOW_APPEARANCE_SYNC_EVENT)({ payload }),
  }
}

const settleWindow = () => new Promise(resolve => setImmediate(resolve))

test('AI applies its saved colors before showing the shared frame without waiting for icons', async () => {
  const pending = Promise.withResolvers()
  const { tree, calls, reads, dispose } = mountAiWindow({ themeMode: pending.promise })
  assert.equal(tree.props['data-window-expanded'], false)
  assert.ok(tree.props.className.includes('settings-shell'))
  assert.equal(tree.props.children[0].props.children.type, 'header')
  await settleWindow()
  assert.deepEqual(calls, [])
  pending.resolve('dark')
  await settleWindow()
  assert.deepEqual(calls, [
    ['show', true, '#2563eb'],
    ['activate_window', 'ai'],
  ])
  assert.ok(!reads.includes('launchpadBackgroundImage'))
  dispose()
  const maximized = mountAiWindow({}, true)
  assert.equal(maximized.tree.props['data-window-expanded'], true)
  maximized.dispose()
  await settleWindow()
  assert.deepEqual(maximized.calls, [])
})

test('AI still shows the saved theme if the accent cannot be loaded', async () => {
  const view = mountAiWindow({ themeAccentColor: Promise.reject(new Error('unavailable')) })
  await settleWindow()
  assert.deepEqual(view.calls, [
    'Failed to sync AI window appearance:',
    ['show', true, undefined],
    ['activate_window', 'ai'],
  ])
  view.saved.themeAccentColor = '#0f766e'
  view.notify()
  await settleWindow()
  assert.equal(view.colors.get('--primary'), '#0f766e')
  view.dispose()
})

test('AI adopts presets live, follows the system only in auto mode and refreshes on focus', async () => {
  const view = mountAiWindow()
  await settleWindow()
  const { saved, media, classes, colors, listeners } = view
  assert.ok(classes.has('dark'))
  assert.equal(colors.get('--primary-foreground'), '#ffffff')
  Object.assign(saved, {
    themeMode: 'light',
    themeAccentColor: '#facc15',
    selectedForegroundTone: 'black',
    folderMaterial: 'coloros',
  })
  view.notify()
  await settleWindow()
  assert.ok(!classes.has('dark'))
  assert.equal(colors.get('--primary'), '#facc15')
  assert.equal(colors.get('--primary-foreground'), '#111827')
  assert.equal(view.root.dataset.folderMaterial, 'coloros')
  media.matches = true
  listeners.get('change')()
  await settleWindow()
  assert.ok(!classes.has('dark'))
  saved.themeMode = 'system'
  view.notify()
  await settleWindow()
  assert.ok(classes.has('dark'))
  media.matches = false
  listeners.get('change')()
  await settleWindow()
  assert.ok(!classes.has('dark'))
  saved.themeMode = 'dark'
  listeners.get('focus')({ payload: true })
  await settleWindow()
  assert.ok(classes.has('dark'))
  assert.equal(view.calls.length, 2)
  view.dispose()
  await settleWindow()
  assert.equal(listeners.size, 0)
})

test('AI ignores old appearance reads and icon-only updates without reopening the window', async () => {
  const pending = Promise.withResolvers()
  const view = mountAiWindow({ themeMode: pending.promise })
  view.saved.themeMode = 'light'
  view.notify()
  await settleWindow()
  const count = view.reads.length
  view.notify({ iconOpacity: 0.5 })
  pending.resolve('dark')
  await settleWindow()
  assert.equal(view.reads.length, count)
  assert.ok(!view.classes.has('dark'))
  assert.deepEqual(view.calls, [
    ['show', false, '#2563eb'],
    ['activate_window', 'ai'],
  ])
  view.dispose()
})

test('custom titlebar handles window actions without dragging buttons or menus', async () => {
  const calls = []
  let maximized = false
  let resized
  let cleanup
  class Element {
    constructor(selector) {
      this.selector = selector
    }
    closest(selectors) {
      return selectors.includes(this.selector) ? this : null
    }
  }
  const chat = {
    isMaximized: async () => maximized,
    onResized: async callback => {
      resized = callback
      return () => calls.push('unsubscribe')
    },
    toggleMaximize: async () => {
      maximized = !maximized
      calls.push('toggle')
    },
    startDragging: async () => calls.push('drag'),
    minimize: async () => calls.push('minimize'),
    close: async () => calls.push('close'),
  }
  let expanded = false
  const { useWindowFrame } = renderModule(
    '../ui/useWindowFrame.ts',
    {
      react: {
        useCallback: callback => callback,
        useState: () => [expanded, value => (expanded = value)],
        useEffect: effect => (cleanup = effect()),
      },
      '@tauri-apps/api/window': { getCurrentWindow: () => chat },
    },
    { Element }
  )
  const { WindowTitlebar } = renderModule('../ui/WindowTitlebar.tsx', {
    'lucide-react': { Copy: 'restore', Minus: 'minimize', Square: 'maximize', X: 'close' },
  })
  const frame = useWindowFrame()
  const header = WindowTitlebar({ frame })
  const buttons = header.props.children[1].props.children.map(item => item.type(item.props))
  assert.deepEqual(
    Array.from(buttons, button => button.props.title),
    ['最小化', '最大化', '关闭']
  )
  for (const selector of ['button', '[data-no-window-drag="true"]']) {
    header.props.onPointerDown({ button: 0, target: new Element(selector) })
    header.props.onDoubleClick({ target: new Element(selector) })
  }
  const target = new Element('header')
  header.props.onPointerDown({ button: 2, target })
  header.props.onPointerDown({ button: 0, target })
  header.props.onDoubleClick({ target })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(expanded, true)
  const restored = WindowTitlebar({ frame: { ...frame, isMaximized: expanded } })
  assert.equal(restored.props.children[1].props.children[1].props.label, '还原窗口')
  maximized = false
  resized()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(expanded, false)
  for (const button of buttons) button.props.onClick()
  cleanup()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['drag', 'toggle', 'minimize', 'toggle', 'close', 'unsubscribe'])
})

test('AI header opens the model configuration directly without returning to the launcher', async () => {
  const calls = []
  const { AiOrganizePanelHeaderActions } = renderModule('./AiOrganizePanelHeaderActions.tsx', {
    'lucide-react': { History: 'history', Plus: 'plus', Settings2: 'settings' },
    '@tauri-apps/api/core': {
      invoke: async (command, input) => calls.push([command, input?.tab, input?.returnToMain]),
    },
    '../ui/toast': { useToast: () => ({ error: assert.fail }) },
  })
  const actions = AiOrganizePanelHeaderActions({})
  const button = actions.props.children.find(child => child.props['aria-label'] === '模型配置')
  button.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [
    ['create_settings_window', 'ai', false],
    ['activate_settings_window', undefined, undefined],
  ])
})

test('AI group and folder artwork use the local thumbnail and recover from missing images', () => {
  let failed
  const { AiOrganizeSnapshotPreview } = renderModule('./AiOrganizeSnapshotPreview.tsx', {
    react: { useState: () => [failed, value => (failed = value)] },
    'lucide-react': { AppWindow: 'fallback', FolderClosed: 'folder' },
    '@/components/icon-grid/views/folderVisualPolicy': {
      scaledRadius: value => value,
      DESKTOP_FOLDER_SURFACE_CLASS: 'folder-icon-surface',
    },
    './aiOrganizePanelModel': { formatSessionTime: () => '' },
  })
  const source = 'http://dgoicon.localhost/one/48'
  const tree = AiOrganizeSnapshotPreview({
    snapshot: { id: 'plan' },
    activeSnapshotId: 'plan',
    groups: [{ id: 'group', folderSize: '1x1', folderName: 'Tools', iconKeys: ['one', 'two'] }],
    iconByKey: new Map([['one', { icon_base64: source }]]),
    resolveIconName: key => key,
  })
  const images = []
  let hasMaterial = false
  let hasEditAction = false
  const collect = element => {
    if (Array.isArray(element)) return element.forEach(collect)
    if (!element?.props) return
    if (element.props.className?.includes('folder-icon-surface')) {
      hasMaterial = true
      assert.equal(element.props.children, undefined)
    }
    if (element.type === 'button' && element.props.children === '修改布局') {
      hasEditAction = true
      assert.match(element.props.className, /rounded-button/)
    }
    if (element.props.source === source) images.push(element)
    else if (typeof element.type === 'function') collect(element.type(element.props))
    else collect(element.props.children)
  }
  collect(tree)
  assert.ok(hasMaterial && hasEditAction)
  assert.equal(images.length, 2)
  for (const { type: render, props } of images) {
    failed = undefined
    const image = render(props)
    assert.equal(image.props.src, source)
    image.props.onError()
    assert.equal(render(props).type, 'fallback')
    assert.equal(render({ ...props, source: `${source}?v=2` }).type, 'img')
  }
})

test('AI updates the launchpad without stealing focus during edits and applies only the visible draft', async () => {
  const calls = []
  const refs = []
  let cursor = 0
  let timer
  let applyPreview
  let dismissPreview
  let dismissed = 0
  let applied = 0
  let request = 0
  let cleanups = []
  const { useAiLaunchpadPreview } = renderModule(
    './useAiLaunchpadPreview.ts',
    {
      react: {
        useEffect: effect => cleanups.push(effect()),
        useEffectEvent: callback => callback,
        useState: () => [request, update => (request = update(request))],
        useRef: current => (refs[cursor++] ??= { current }),
      },
      '@tauri-apps/api/window': {
        getCurrentWindow: () => ({
          listen: async (name, callback) => {
            if (name === 'desktopgo:apply-preview') applyPreview = id => callback({ payload: id })
            if (name === 'desktopgo:dismiss-preview') {
              dismissPreview = key => callback({ payload: key })
            }
            return () => {}
          },
        }),
      },
      '@tauri-apps/api/core': {
        invoke: async (command, args) => {
          calls.push(args?.action ?? command)
          return { id: calls.length }
        },
      },
      '../ui/toast': { useToast: () => ({ error: assert.fail }) },
    },
    {
      window: {
        setTimeout: callback => (timer = callback),
        clearTimeout: () => (timer = null),
      },
    }
  )
  const render = (phase, name) => {
    cleanups.forEach(dispose => dispose?.())
    cleanups = []
    cursor = 0
    const draft = { version: 'original', groups: [{ folder_name: name }], websites: [] }
    return useAiLaunchpadPreview(
      phase,
      'snapshot',
      draft,
      async pending => {
        await pending
        applied++
      },
      () => dismissed++
    )
  }
  const settle = () => new Promise(resolve => setImmediate(resolve))
  render('preview', 'Tools')
  timer()
  await settle()
  assert.deepEqual(calls, ['showPreview', 'activate_main_window'])
  render('preview', 'Tool')
  const actions = render('preview', 'Utilities')
  timer()
  await settle()
  assert.deepEqual(calls, ['showPreview', 'activate_main_window', 'showPreview'])
  applyPreview(1)
  await settle()
  assert.equal(applied, 0)
  actions.reveal()
  render('preview', 'Utilities')
  timer()
  await settle()
  assert.deepEqual(calls.slice(-2), ['showPreview', 'activate_main_window'])
  applyPreview(4)
  applyPreview(4)
  await settle()
  assert.equal(applied, 1)
  render('idle', '')
  await settle()
  assert.equal(calls.at(-1), 'clearPreview')
  render('preview', 'Another plan')
  timer()
  await settle()
  dismissPreview('snapshot:0')
  assert.equal(dismissed, 0)
  dismissPreview('snapshot:1')
  assert.equal(dismissed, 1)
  applyPreview(7)
  await settle()
  assert.equal(applied, 1)
})

test('settings only requests CLI installation on an explicit click', async () => {
  const calls = []
  const state = []
  let cursor = 0
  let mounted = false
  const { CliInstallCard } = renderModule('../settings/CliInstallCard.tsx', {
    react: {
      useState: initial => {
        const index = cursor++
        if (state.length <= index) state.push(initial)
        return [state[index], value => (state[index] = value)]
      },
      useEffect: effect => {
        if (!mounted) effect()
        mounted = true
      },
    },
    '@tauri-apps/api/core': {
      invoke: async (command, { install }) => {
        calls.push([command, install])
        return { installed: install, current: install, path: 'bin/desktopgo-cli.exe' }
      },
    },
    'lucide-react': { Terminal: 'terminal' },
    '../ui/button': { Button: 'button' },
    '../ui/setting-components': { SettingCard: 'card' },
  })
  const button = () => {
    cursor = 0
    return CliInstallCard().props.children.props.children[1].props
  }
  assert.ok(button().disabled)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [['cli_status', false]])
  assert.equal(button().children[1], '安装 CLI')
  await button().onClick()
  assert.deepEqual(calls[1], ['cli_status', true])
  assert.ok(button().disabled)
  assert.equal(button().children[1], 'CLI 已安装')
})
