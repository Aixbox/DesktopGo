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
  Object.assign(modules, {
    react: hooks.react,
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
  const { GeneralSettingsPanel } = load('../settings/GeneralSettingsPanel.tsx', modules)
  function render() {
    const controls = []
    function visit(node) {
      if (Array.isArray(node)) return node.map(visit).join('')
      if (!node?.props) return typeof node === 'string' ? node : ''
      const text = visit(node.props.children)
      controls.push({ ...node.props, type: node.type, text })
      return text
    }
    const text = visit(hooks.render(() => GeneralSettingsPanel({})))
    return {
      text,
      input: controls.find(item => item['aria-label'] === '启动台快捷键'),
      save: controls.find(item => item.type === 'button' && item.text === '保存快捷键'),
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
    getSetting: async key => (key === 'launchpadShortcut' ? 'alt+KeyK' : 'launchpad'),
    setSetting: async (...args) => writes.push(args),
  }
  const core = modules['@tauri-apps/api/core']
  const invoke = core.invoke
  let occupied = true
  core.invoke = async (command, args) => {
    if (command !== 'update_launchpad_shortcut') return invoke(command, args)
    if (occupied) throw new Error('Already registered')
    return args.shortcut === 'Alt+K' ? 'alt+KeyK' : 'alt+KeyP'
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
    ['launchpadShortcut', 'alt+KeyK'],
    ['launchpadShortcut', 'alt+KeyP'],
  ])
})
