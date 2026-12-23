import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createContext } from 'react'
import * as jsx from 'react/jsx-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { EN_SHORTCUT_MESSAGES } from '../../lib/i18n/shortcutMessages.ts'
import { LAUNCHPAD_SHOWN_EVENT } from '../../lib/windowPersistent.ts'

const settle = () => new Promise(resolve => setImmediate(resolve))

function load(file, modules, globals = {}) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const exports = {}
  runInNewContext(outputText, { ...globals, exports, require: name => modules[name] ?? {} })
  return exports
}

function setup(status, english = false) {
  const events = new Map()
  const alerts = []
  const calls = []
  const dismissed = []
  const main = {
    visible: false,
    async listen(event, handler) {
      events.set(event, handler)
      return () => events.delete(event)
    },
    onFocusChanged(handler) {
      return this.listen('focus', handler)
    },
    show() {
      this.visible = true
    },
  }
  let consumed = false
  let effect
  const modules = {
    react: {
      useEffect: fn => {
        effect = fn
      },
    },
    'react/jsx-runtime': jsx,
    '@tauri-apps/api/window': { getCurrentWindow: () => main },
    '@tauri-apps/api/core': {
      async invoke(command, args) {
        calls.push([command, args])
        if (command === 'get_launchpad_shortcut_status') return status
        if (command === 'take_launchpad_shortcut_notice') {
          if (consumed || !main.visible || !status.unavailable.length) return null
          consumed = true
          return status
        }
      },
    },
    '@/lib/i18n': {
      useI18n: () => ({ language: 'zh' }),
      translate(message, params) {
        const template = english ? EN_SHORTCUT_MESSAGES[message] : message
        return template.replace(/\{(\w+)\}/g, (_, key) => params[key])
      },
    },
    '@/lib/windowPersistent': { LAUNCHPAD_SHOWN_EVENT },
    '@/components/ui/toast': {
      useToast: () => ({
        error: (message, options) => alerts.push({ message, ...options }),
        dismissToast: id => dismissed.push(id),
        success() {},
        info() {},
      }),
    },
  }
  modules['@/lib/launchpadShortcut'] = load('../../lib/launchpadShortcut.ts', modules)
  modules['@/components/settings/shortcut'] = load('../settings/shortcut.ts', modules)
  load('./useLaunchpadShortcutNotice.ts', modules).useLaunchpadShortcutNotice()
  return { mount: effect, main, events, alerts, dismissed, calls, modules }
}

test('hidden warmup, Strict Mode and overlapping show/focus events deliver one actionable alert', async () => {
  const app = setup({ active: null, unavailable: ['alt+KeyK', 'control+Space'] })
  app.mount()()
  const unmount = app.mount()
  await settle()
  assert.equal(app.alerts.length, 0)
  app.main.show()
  app.events.get('focus')({ payload: true })
  await app.events.get(LAUNCHPAD_SHOWN_EVENT)({ payload: 'onboarding' })
  await app.events.get(LAUNCHPAD_SHOWN_EVENT)({ payload: null })
  assert.equal(app.alerts.length, 1)
  const [alert] = app.alerts
  assert.match(alert.message, /Alt \+ K.*Ctrl \+ Space.*占用.*托盘.*设置 → 快捷键与焦点/)
  assert.equal(alert.duration, 0)
  assert.equal(alert.action.label, '修改快捷键')
  alert.action.onClick()
  await settle()
  assert.equal(app.calls.at(-2)[0], 'create_settings_window')
  assert.deepEqual({ ...app.calls.at(-2)[1] }, { returnToMain: true, tab: 'launchpad-shortcut' })
  assert.equal(app.calls.at(-1)[0], 'activate_settings_window')
  unmount()
  assert.equal(app.events.size, 0)
})

test('already visible at subscription time shows the localized temporary shortcut until recovery', async () => {
  const app = setup({ active: 'control+alt+Space', unavailable: ['shift+KeyT'] }, true)
  app.main.show()
  app.mount()
  await settle()
  assert.equal(app.alerts.length, 1)
  assert.match(app.alerts[0].message, /Shift \+ T.*in use.*Ctrl \+ Alt \+ Space.*Settings/)
  assert.equal(app.alerts[0].action.label, 'Change shortcut')
  app.events.get('desktopgo:launchpad-shortcut-restored')()
  assert.deepEqual(app.dismissed, [1])
  assert.equal(app.events.size, 0)
})

test('a working shortcut creates no startup alert or extra focus handlers', async () => {
  const app = setup({ active: 'control+Space', unavailable: [] })
  app.main.show()
  app.mount()
  await settle()
  assert.equal(app.events.size, 0)
  assert.equal(app.alerts.length, 0)
})

test('onboarding reports window readiness before the shortcut query resolves and renders a persistent alert', async () => {
  const status = { active: null, unavailable: ['control+Space'] }
  const { main, modules, calls } = setup(status)
  const query = Promise.withResolvers()
  const core = modules['@tauri-apps/api/core']
  const invoke = core.invoke
  core.invoke = async command => {
    if (command === 'get_launchpad_shortcut_status') return query.promise
    if (command === 'notify_main_window_ready') main.show()
    return invoke(command)
  }
  const noop = () => {}
  const { react, render } = hookState()
  const { ToastProvider } = load(
    '../ui/toast.tsx',
    {
      ...modules,
      react: { ...react, createContext, useMemo: fn => fn() },
      '@/lib/utils': { cn: () => '' },
      'lucide-react': { X: 'span', AlertCircle: 'span' },
    },
    { window: { setTimeout: () => assert.fail('startup alert must not expire') } }
  )
  const toast = render(() => ToastProvider({})).props.value
  Object.assign(modules, {
    react,
    '@/components/ui/toast': { useToast: () => toast },
    '@/lib/onboarding': { loadOnboarding: async () => ({}) },
    '@/lib/settingsStore': { getSetting: async () => false },
    '@/lib/theme': { getSavedTheme: noop, applyTheme: noop },
    '@/lib/windowStyle': { getSavedWindowStyle: noop, applyWindowStyle: noop },
    '@/lib/appearance': { applySavedAppearance: noop },
    '@/lib/useDesktopTileMode': { useDesktopTileMode: () => ({}) },
    '@/stores/iconStore': {
      useIconStore: Object.assign(() => false, {
        getState: () => ({ applyWindowMode: noop }),
      }),
    },
  })
  main.onScaleChanged = async () => noop
  main.emitTo = noop
  modules['./useLaunchpadShortcutNotice'] = load('./useLaunchpadShortcutNotice.ts', modules)
  const { useLaunchpadWindowController } = load('./useLaunchpadWindowController.ts', modules, {
    URL,
    window: { location: { href: 'https://localhost/' } },
  })
  let onboarding = false
  const mount = () => {
    const provider = ToastProvider({})
    useLaunchpadWindowController({
      hydrateSettings: noop,
      fetchIcons: noop,
      openOnboarding: () => {
        onboarding = true
      },
    })
    return provider
  }
  render(mount)
  await settle()
  render(mount)
  await settle()
  assert.ok(onboarding && main.visible)
  assert.equal(calls.filter(([command]) => command === 'notify_main_window_ready').length, 1)
  query.resolve(status)
  await settle()
  const html = renderToStaticMarkup(render(mount))
  assert.match(html, /role="alert".*Ctrl \+ Space.*修改快捷键/)
  assert.match(html, /aria-label="关闭提示"/)
})

function hookState() {
  let slot = 0
  const state = []
  const deps = []
  const effects = []
  const react = {
    useEffect(fn, next = []) {
      const i = slot++
      if (!deps[i] || next.some((item, index) => item !== deps[i][index])) effects.push(fn)
      deps[i] = next
    },
    useCallback: fn => fn,
    useRef(current) {
      return (state[slot++] ??= { current })
    },
    useState(initial) {
      const i = slot++
      if (!(i in state)) state[i] = initial
      return [
        state[i],
        value => {
          state[i] = typeof value === 'function' ? value(state[i]) : value
        },
      ]
    },
  }
  function render(fn) {
    slot = 0
    const result = fn()
    effects.splice(0).forEach(run => run())
    return result
  }
  return { react, render }
}

function renderSettings(modules) {
  const hooks = hookState()
  const toast = modules['@/components/ui/toast'].useToast()
  const settings = modules['@/lib/settingsStore']
  Object.assign(modules, {
    react: hooks.react,
    '@/lib/settingsStore': {
      ...settings,
      getSetting: async key =>
        key === 'launchpadOpenFocusTarget' ? 'launchpad' : settings.getSetting(key),
    },
    '@/components/ui/toast': { useToast: () => toast },
    '@/components/hidden-icons/useLaunchpadEntries': {
      useDrawerMode: () => ({ value: false, setValue() {} }),
    },
    './shortcut': modules['@/components/settings/shortcut'],
    '@/lib/launchpadOpenFocus': { DEFAULT_LAUNCHPAD_OPEN_FOCUS_TARGET: 'launchpad' },
    '@/lib/utils': { cn: () => '' },
    '@/stores/iconStore': { useIconStore: Object.assign(() => ({}), { setState() {} }) },
    '@/lib/useDesktopTileMode': { useDesktopTileMode: () => ({}) },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/input': { Input: 'input' },
  })
  modules['./useShortcutCapture'] = load('../settings/useShortcutCapture.ts', modules, {
    navigator: { userAgent: 'Windows' },
  })
  modules['./ShortcutSettingCard'] = load('../settings/ShortcutSettingCard.tsx', modules)
  const { GeneralSettingsPanel } = load('../settings/GeneralSettingsPanel.tsx', modules)
  function render(id = 'launchpad-shortcut') {
    const controls = []
    function visit(node) {
      if (Array.isArray(node)) return node.map(visit).join('')
      if (!node?.props) return typeof node === 'string' ? node : ''
      if (node.props.settingId && node.props.settingId !== id && typeof node.type !== 'function')
        return ''
      if (typeof node.type === 'function') return visit(node.type(node.props))
      const text = visit(node.props.children)
      controls.push({ ...node.props, type: node.type, text })
      return text
    }
    const text = hooks.render(() => visit(GeneralSettingsPanel({})))
    const button = label => controls.find(item => item.type === 'button' && item.text === label)
    const card = controls.find(item => item.settingId === id)
    return {
      text,
      label: card.label,
      description: card.desc,
      input: controls.find(item => item.type === 'input'),
      save: button('保存快捷键'),
      reset: button('恢复默认'),
      record: button('录制快捷键') ?? button('取消录制'),
    }
  }
  render()
  return render
}

test('settings keeps the unavailable draft, retries it and then permits replacing it', async () => {
  const { modules, alerts } = setup({ active: 'control+Space', unavailable: ['alt+KeyK'] })
  const writes = []
  modules['@/lib/settingsStore'] = {
    DEFAULT_LAUNCHPAD_SHORTCUT: 'Ctrl+Space',
    DEFAULT_SEARCH_SHORTCUT: 'Alt+Space',
    getSetting: async key => (key === 'launchpadShortcut' ? 'alt+KeyK' : 'alt+Space'),
  }
  const core = modules['@tauri-apps/api/core']
  const invoke = core.invoke
  let occupied = true
  core.invoke = async (command, args) => {
    if (command === 'get_search_shortcut_status') return { active: 'alt+Space', unavailable: [] }
    if (command !== 'update_launchpad_shortcut') return invoke(command, args)
    if (occupied) throw new Error('Already registered')
    writes.push([command, args.shortcut])
    return args.shortcut === 'alt+KeyK' ? 'alt+KeyK' : 'alt+KeyP'
  }
  const render = renderSettings(modules)
  await settle()
  assert.equal(render().input.value, 'Alt+K')
  assert.match(render().text, /未生效：Alt \+ K.*本次使用：Ctrl \+ Space/)
  assert.equal(render().save.disabled, false)
  render().save.onClick()
  await settle()
  assert.equal(alerts.length, 1)
  assert.deepEqual(writes, [])
  assert.equal(render().save.disabled, false)
  occupied = false
  render().save.onClick()
  await settle()
  assert.match(render().text, /当前生效：Alt \+ K/)
  assert.equal(render().save.disabled, true)
  render().input.onChange({ target: { value: 'Alt+P' } })
  render().save.onClick()
  await settle()
  assert.match(render().text, /当前生效：Alt \+ P/)
  assert.deepEqual(writes, [
    ['update_launchpad_shortcut', 'alt+KeyK'],
    ['update_launchpad_shortcut', 'Alt+P'],
  ])
})

test('shortcut editors record one at a time, reset independently and save to their own commands', async () => {
  const { modules } = setup({ active: 'control+KeyK', unavailable: [] })
  modules['@/lib/settingsStore'] = {
    DEFAULT_LAUNCHPAD_SHORTCUT: 'Ctrl+Shift+Space',
    DEFAULT_SEARCH_SHORTCUT: 'Ctrl+Ctrl',
    getSetting: async key => (key === 'launchpadShortcut' ? 'control+KeyK' : 'alt+KeyS'),
  }
  const core = modules['@tauri-apps/api/core']
  const invoke = core.invoke
  const writes = []
  core.invoke = async (command, args) => {
    if (command === 'get_search_shortcut_status') return { active: 'alt+KeyS', unavailable: [] }
    if (command === 'update_search_shortcut' || command === 'update_launchpad_shortcut') {
      writes.push([command, args.shortcut])
      return command === 'update_search_shortcut' ? 'Ctrl+Ctrl' : 'shift+control+Space'
    }
    return invoke(command, args)
  }
  const main = renderSettings(modules)
  const search = () => main('search-shortcut')
  await settle()
  assert.equal(main().label, '启动台快捷键')
  assert.equal(search().label, '独立搜索框快捷键')
  assert.equal(main().input.value, 'Ctrl+K')
  assert.equal(search().input.value, 'Alt+S')
  main().record.onClick()
  assert.equal(main().input.readOnly, true)
  search().record.onClick()
  assert.equal(main().input.readOnly, false)
  assert.equal(search().input.readOnly, true)
  search().input.onKeyDown({
    ctrlKey: true,
    altKey: true,
    code: 'KeyX',
    key: 'x',
    preventDefault() {},
    stopPropagation() {},
  })
  assert.equal(search().input.value, 'Ctrl+Alt+KeyX')
  assert.equal(search().input.readOnly, false)
  search().reset.onClick()
  assert.equal(search().input.value, 'Ctrl+Ctrl')
  assert.equal(main().input.value, 'Ctrl+K')
  search().save.onClick()
  await settle()
  assert.match(search().text, /当前生效：Ctrl \+ Ctrl/)
  assert.equal(search().save.disabled, true)
  main().reset.onClick()
  main().save.onClick()
  await settle()
  assert.match(main().text, /当前生效：Ctrl \+ Shift \+ Space/)
  assert.equal(search().input.value, 'Ctrl+Ctrl')
  assert.deepEqual(writes, [
    ['update_search_shortcut', 'Ctrl+Ctrl'],
    ['update_launchpad_shortcut', 'Ctrl+Shift+Space'],
  ])
})

test('standalone search records two separate Ctrl taps on release and saves the gesture', async () => {
  const { modules } = setup({ active: 'control+Space', unavailable: [] })
  modules['@/lib/settingsStore'] = {
    DEFAULT_LAUNCHPAD_SHORTCUT: 'Ctrl+Space',
    DEFAULT_SEARCH_SHORTCUT: 'Ctrl+Ctrl',
    getSetting: async key => (key === 'launchpadShortcut' ? 'Ctrl+Space' : 'Alt+Space'),
  }
  const core = modules['@tauri-apps/api/core']
  const invoke = core.invoke
  const saved = []
  core.invoke = async (command, args) => {
    if (command === 'get_search_shortcut_status') return { active: 'alt+Space', unavailable: [] }
    if (command !== 'update_search_shortcut') return invoke(command, args)
    saved.push(args.shortcut)
    return args.shortcut
  }
  const main = renderSettings(modules)
  const search = () => main('search-shortcut')
  await settle()
  const ctrl = (timeStamp, ctrlKey) => ({
    key: 'Control',
    code: 'ControlLeft',
    ctrlKey,
    timeStamp,
    preventDefault() {},
    stopPropagation() {},
  })
  const tap = (card, start) => {
    card.input.onKeyDown(ctrl(start, true))
    card.input.onKeyUp(ctrl(start + 40, false))
  }
  main().record.onClick()
  tap(main(), 1)
  tap(main(), 151)
  assert.equal(main().input.readOnly, true)
  search().record.onClick()
  tap(search(), 300)
  search().input.onKeyDown(ctrl(400, true))
  search().input.onKeyDown({ ...ctrl(410, true), key: 'c', code: 'KeyC' })
  assert.equal(search().input.value, 'Ctrl+KeyC')
  search().record.onClick()
  tap(search(), 500)
  tap(search(), 1000)
  assert.equal(search().input.readOnly, true)
  search().input.onKeyDown(ctrl(1120, true))
  assert.equal(search().input.readOnly, true)
  search().input.onKeyUp(ctrl(1160, false))
  assert.equal(search().input.value, 'Ctrl+Ctrl')
  assert.equal(search().input.readOnly, false)
  search().save.onClick()
  await settle()
  assert.deepEqual(saved, ['Ctrl+Ctrl'])
  assert.match(search().text, /当前生效：Ctrl \+ Ctrl/)
  assert.equal(main().input.value, 'Ctrl+Space')
  search().input.onChange({ target: { value: 'Alt+Space' } })
  search().save.onClick()
  await settle()
  assert.deepEqual(saved, ['Ctrl+Ctrl', 'Alt+Space'])
})

test('a conflicting search draft can be corrected while the launchpad key stays active', async () => {
  const { modules, alerts } = setup({ active: 'alt+Space', unavailable: [] })
  modules['@/lib/settingsStore'] = {
    DEFAULT_LAUNCHPAD_SHORTCUT: 'Ctrl+Space',
    DEFAULT_SEARCH_SHORTCUT: 'Alt+Space',
    getSetting: async () => 'alt+Space',
  }
  const core = modules['@tauri-apps/api/core']
  const invoke = core.invoke
  core.invoke = async (command, args) => {
    if (command === 'get_search_shortcut_status')
      return { active: null, unavailable: ['alt+Space'] }
    if (command !== 'update_search_shortcut') return invoke(command, args)
    if (args.shortcut !== 'Alt+P') throw '启动台与独立搜索框不能使用同一个快捷键。'
    return 'alt+KeyP'
  }
  const main = renderSettings(modules)
  const search = () => main('search-shortcut')
  await settle()
  assert.match(main().text, /当前生效：Alt \+ Space/)
  assert.match(search().text, /未生效：Alt \+ Space/)
  assert.match(search().text, /与启动台快捷键或其他应用冲突/)
  search().save.onClick()
  await settle()
  assert.match(alerts[0].message, /同一个快捷键/)
  assert.equal(alerts[0].title, '独立搜索框快捷键')
  assert.equal(search().save.disabled, false)
  search().input.onChange({ target: { value: 'Alt + P' } })
  search().save.onClick()
  await settle()
  assert.match(search().text, /当前生效：Alt \+ P/)
  assert.match(main().text, /当前生效：Alt \+ Space/)
})
