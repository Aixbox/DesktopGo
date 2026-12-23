import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsxRuntime from 'react/jsx-runtime'
import { createContext } from 'react'
import * as icons from 'lucide-react'
import ts from 'typescript'
import { guideSteps } from './guideSteps.ts'

const initial = {
  defaultDirectory: 'D:/Imported Files',
  originalAppearance: { themeMode: 'system' },
  preferences: {
    appearance: { themeMode: 'system' },
    launchpadShortcut: 'Alt + Space',
    launchOnStartup: false,
    desktopTileEnabled: false,
    moveDroppedFiles: false,
    importedFilesDirectory: '',
    launchpadGridViewMode: 'paged',
    iconSize: 'medium',
    dockEnabled: true,
    launchpadOpenFocusTarget: 'launchpad',
  },
}

function load(path, modules) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const exports = {}
  runInNewContext(outputText, {
    exports,
    document: { hidden: false },
    require(name) {
      if (name.endsWith('.svg')) return { default: name }
      assert.ok(name in modules, name)
      return modules[name]
    },
  })
  return exports
}

function visit(node, elements) {
  if (Array.isArray(node)) return node.map(child => visit(child, elements)).join('')
  if (!node?.props) return typeof node === 'string' ? node : ''
  if (typeof node.type === 'function') return visit(node.type(node.props), elements)
  const text = visit(node.props.children, elements)
  elements.push({ type: node.type, ...node.props, text })
  return text
}

function mountGuide(finish = async () => {}, defaultShortcut = 'Ctrl+Space') {
  const states = []
  let slot = 0
  const saves = []
  const completed = []
  const commands = []
  const modules = {
    '@tauri-apps/api/core': { invoke: async (...args) => commands.push(args) },
    '@tauri-apps/api/event': { emit: async () => {} },
    '@/lib/aiConfigStore': {},
    '@/components/ai/useAiOrganizeConfig': { useAiOrganizeConfig: () => ({ aiConfig: null }) },
    '@/lib/windowPersistent': {},
    '@/lib/appearancePolicy': { FOREGROUND_TONE_COLOR: {}, LABEL_TONE_TEXT_SHADOW: {} },
    '@/lib/appearancePresets': { matchesAppearance: (a, b) => a.themeMode === b.themeMode },
    '@/lib/appearance': { applyAppearance() {} },
    '@/lib/theme': { applyTheme() {} },
    '@/lib/importedFilesDirectory': { chooseImportedFilesDirectory: async () => 'D:/Shortcuts' },
    '@/lib/settingsStore': { DEFAULT_LAUNCHPAD_SHORTCUT: defaultShortcut },
    '@/components/settings/AppearancePresetPicker': {
      AppearancePresetPicker: 'presets',
      AppearanceBackdrop: 'wallpaper',
    },
    '@/components/settings/CliInstallCard': { CliInstallCard: 'cli' },
    '@/components/ui/input': { Input: 'input' },
    react: {
      useEffect() {},
      createContext,
      useRef: current => ({ current }),
      useLayoutEffect: callback => callback(),
      useState(value) {
        const index = slot++
        if (!(index in states)) states[index] = value
        return [
          states[index],
          next => {
            states[index] = typeof next === 'function' ? next(states[index]) : next
          },
        ]
      },
    },
    'react/jsx-runtime': jsxRuntime,
    'lucide-react': icons,
    '@/components/Logo': { LogoIcon: 'logo' },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/inputStyles': {},
    '@/components/ui/scrubberTickVisibility': {},
    '@/lib/i18n': { translate: message => message, useI18n: () => ({ t: message => message }) },
    '@/lib/onboarding': {
      finishOnboarding(before, draft, importAfterSave) {
        commands.push(['finish', importAfterSave])
        assert.equal(before, initial.preferences)
        saves.push(draft)
        return finish()
      },
    },
    '@/stores/iconStore': {
      useIconStore: { getState: () => ({ hydrateSettings: async () => {} }) },
    },
    './guideSteps': { guideSteps },
    './onboarding.css': {},
  }
  modules['@/components/ui/setting-components'] = load('../ui/setting-components.tsx', modules)
  modules['@/components/settings/shortcut'] = load('../settings/shortcut.ts', modules)
  modules['./GuideOptions'] = load('./GuideOptions.tsx', modules)
  modules['./GuideContent'] = load('./GuideContent.tsx', modules)
  modules['./LaunchpadPreview'] = load('./LaunchpadPreview.tsx', modules)
  const Page = load('./OnboardingPage.tsx', modules).default
  function render() {
    slot = 0
    const elements = []
    visit(Page({ initial, onComplete: value => completed.push(value) }), elements)
    return elements
  }
  function button(label) {
    const match = render().find(
      item => item.type === 'button' && (item['aria-label'] || item.text) === label
    )
    assert.ok(match, label)
    return match
  }
  return { render, button, commands, click: label => button(label).onClick(), saves, completed }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('six setup topics lead from appearance to quick import with optional AI actions', async () => {
  const { render, click, commands, saves } = mountGuide()
  const topics = ['外观', '布局', '图标', '快捷键', 'AI 整理', '导入']
  for (const [index, label] of topics.entries()) {
    if (index) click('下一步')
    const page = render()
    assert.deepEqual(
      page.filter(item => item['aria-current'] === 'step').map(item => item.text),
      [label]
    )
    assert.ok(page.find(item => item.type === 'h1').text.includes(guideSteps[index].title))
    if (label === '快捷键') {
      assert.ok(page.some(item => item.type === 'h1' && item.text.includes('随时呼出启动台')))
      assert.ok(
        page.some(item => item.type === 'div' && item.text.includes('Alt+Space随时呼出启动台'))
      )
      assert.deepEqual(
        page.filter(item => item.type === 'kbd').map(item => item.text),
        ['Alt', 'Space']
      )
    }
    if (label === 'AI 整理') {
      assert.ok(page.some(item => item.type === 'cli' && item.compact))
      const folders = () => render().filter(item => item.className === 'preview-folder')
      assert.equal(folders().length, 5)
      click('整理前')
      assert.equal(folders().length, 0)
      assert.ok(render().some(item => item.className === 'preview-dock'))
      assert.deepEqual(commands, [])
      click('配置模型')
      await settle()
      assert.equal(commands[0][0], 'create_settings_window')
      assert.deepEqual({ ...commands[0][1] }, { returnToMain: true, tab: 'ai' })
      assert.equal(commands[1][0], 'activate_settings_window')
    }
  }
  assert.ok(!render().some(item => item.type === 'button' && item.text === '下一步'))
  assert.deepEqual(saves, [])
})

test('all preferences survive navigation and are passed to the final import action', async () => {
  const { render, click, button, saves, completed, commands } = mountGuide()
  const toggles = () => render().filter(item => item.role === 'switch')
  const appearance = { themeMode: 'dark' }
  render()
    .find(item => item.type === 'presets')
    .onSelect(appearance)
  assert.equal(render().find(item => item.type === 'wallpaper').profile, appearance)
  click('下一步')
  assert.ok(render().some(item => item.text.includes('分页网格或侧栏分组')))
  button('分页网格').onKeyDown({ key: 'ArrowRight', preventDefault() {}, currentTarget: {} })
  assert.ok(render().some(item => item['aria-live'] === 'polite' && item.text.includes('侧栏分组')))
  assert.ok(render().some(item => item.className === 'preview-sidebar'))
  click('大')
  toggles()[0].onClick()
  toggles()[1].onClick()
  click('下一步')
  toggles()[0].onClick()
  click('更改导入目录')
  await settle()
  assert.ok(render().some(item => item.text === 'D:/Shortcuts'))
  click('恢复默认路径')
  assert.ok(render().some(item => item.text === initial.defaultDirectory))
  click('更改导入目录')
  await settle()
  click('上一步')
  assert.equal(button('侧栏分组')['aria-checked'], true)
  assert.equal(button('大')['aria-checked'], true)
  assert.deepEqual(
    toggles().map(item => item['aria-checked']),
    [true, false]
  )
  click('快捷键')
  click('聚焦搜索栏')
  toggles()[0].onClick()
  render()
    .find(item => item.type === 'input')
    .onChange({ target: { value: 'Ctrl+Alt+K' } })
  click('导入')
  assert.deepEqual(saves, [])
  click('保存并选择应用')
  assert.equal(button('上一步').disabled, true)
  assert.equal(button('布局').disabled, true)
  await settle()
  assert.deepEqual(
    { ...saves[0] },
    {
      appearance,
      launchpadGridViewMode: 'scroll',
      desktopTileEnabled: true,
      iconSize: 'large',
      dockEnabled: false,
      moveDroppedFiles: true,
      importedFilesDirectory: 'D:/Shortcuts',
      launchpadShortcut: 'Ctrl+Alt+K',
      launchOnStartup: true,
      launchpadOpenFocusTarget: 'search',
    }
  )
  assert.deepEqual(commands, [['finish', true]])
  assert.deepEqual(completed, [true])
})

test('skipping a partially edited guide keeps the original settings', async () => {
  const { click, saves, completed } = mountGuide()
  click('布局')
  click('小')
  click('快捷键')
  click('跳过引导')
  await settle()
  assert.deepEqual(saves, [undefined])
  assert.deepEqual(completed, [false])
})

test('save and open retries from the current page without losing the draft', async () => {
  let attempts = 0
  const { render, click, button, saves, completed } = mountGuide(async () => {
    if (++attempts === 1) throw new Error('save failed')
  })
  click('快捷键')
  click('聚焦搜索栏')
  click('保存并进入')
  await settle()
  assert.ok(render().some(item => item.role === 'alert'))
  assert.equal(button('聚焦搜索栏')['aria-checked'], true)
  assert.deepEqual(completed, [])
  click('保存并进入')
  await settle()
  assert.equal(saves[1], saves[0])
  assert.equal(saves[1].launchpadOpenFocusTarget, 'search')
  assert.deepEqual(completed, [false])
})

test('recording captures a key combination, Escape cancels recording, and restore resets the draft', () => {
  const { render, click } = mountGuide()
  const input = () => render().find(item => item.type === 'input')
  const key = (key, code) =>
    input().onKeyDown({ key, code, ctrlKey: true, preventDefault() {}, stopPropagation() {} })
  click('快捷键')
  click('录制快捷键')
  key('k', 'KeyK')
  assert.equal(input().value, 'Ctrl+KeyK')
  click('录制快捷键')
  key('Escape', 'Escape')
  assert.equal(input().value, 'Ctrl+KeyK')
  click('恢复默认')
  assert.equal(input().value, 'Ctrl+Space')
})

test('DesktopGo Test restores its own launchpad shortcut in onboarding', () => {
  const { render, click } = mountGuide(undefined, 'Ctrl+Alt+Space')
  click('快捷键')
  click('恢复默认')
  assert.equal(render().find(item => item.type === 'input').value, 'Ctrl+Alt+Space')
})

function setupStore(failAt) {
  const settings = { ...initial.preferences, onboardingPending: true }
  const calls = []
  let persisted = { ...settings }
  let registered = settings.launchpadShortcut
  const record = name => {
    calls.push(name)
    if (name === failAt) throw new Error(name)
  }
  const service = load('../../lib/onboarding.ts', {
    '@tauri-apps/api/core': {
      async invoke(command, args) {
        record(command)
        switch (command) {
          case 'update_launchpad_shortcut':
            registered = args.shortcut
            settings.launchpadShortcut = registered
            persisted.launchpadShortcut = registered
            return registered
          case 'set_imported_files_directory':
            settings.importedFilesDirectory = args.path
            return args.path
          case 'get_launch_on_startup_enabled':
            return settings.launchOnStartup
          case 'update_launch_on_startup_enabled':
            settings.launchOnStartup = args.enabled
            return args.enabled
          case 'get_default_imported_files_directory':
            return initial.defaultDirectory
          default:
            assert.fail(command)
        }
      },
    },
    './settingsStore': {
      getSetting: async key => settings[key],
      setSetting: async (key, value) => {
        settings[key] = value
      },
      saveSettings: async () => {
        record('save')
        persisted = { ...settings }
      },
    },
    './desktopTile': {
      getDesktopTileEnabled: async () => settings.desktopTileEnabled,
      setDesktopTileEnabled: async (enabled, openImport) => {
        assert.equal(persisted.onboardingPending, false)
        assert.equal(persisted.launchpadShortcut, registered)
        record('tile')
        calls.push({ enabled, openImport })
      },
    },
    './appearancePresets': { matchesAppearance: (a, b) => a.themeMode === b.themeMode },
    './appearancePresetStore': {
      loadAppearanceProfile: async () => settings.appearance,
      getOriginalAppearance: async appearance => appearance,
      saveAppearancePreset: async appearance => {
        settings.appearance = appearance
      },
    },
  })
  return { service, settings, calls, persisted: () => persisted, registered: () => registered }
}

const edited = {
  ...initial.preferences,
  appearance: { themeMode: 'dark' },
  launchpadShortcut: 'Ctrl+Alt+T',
  launchOnStartup: true,
  importedFilesDirectory: 'D:/Imports',
  desktopTileEnabled: true,
  iconSize: 'large',
  moveDroppedFiles: true,
}

test('saves before replacing the webview and retains concurrent updates to untouched settings', async () => {
  const { service, calls, settings, persisted } = setupStore()
  const state = await service.loadOnboarding()
  assert.deepEqual({ ...state.preferences }, initial.preferences)
  settings.dockEnabled = false
  await service.finishOnboarding(state.preferences, edited, true)
  assert.deepEqual(calls.slice(-4), [
    'save',
    'update_launchpad_shortcut',
    'tile',
    { enabled: true, openImport: true },
  ])
  assert.equal(persisted().dockEnabled, false)
  assert.equal(persisted().moveDroppedFiles, true)
  assert.equal(persisted().launchOnStartup, true)
  assert.equal(persisted().appearance.themeMode, 'dark')
  assert.equal(await service.loadOnboarding(), null)
})

for (const failure of [
  'update_launchpad_shortcut',
  'set_imported_files_directory',
  'save',
  'tile',
]) {
  test('restores native registration and preferences after failure at ' + failure, async () => {
    const { service, settings, registered, persisted, calls } = setupStore(failure)
    await assert.rejects(service.finishOnboarding(initial.preferences, edited), new RegExp(failure))
    if (failure === 'save') assert.ok(!calls.includes('update_launchpad_shortcut'))
    assert.deepEqual(settings, { ...initial.preferences, onboardingPending: true })
    assert.equal(registered(), initial.preferences.launchpadShortcut)
    assert.deepEqual(persisted(), settings)
  })
}

test('skip completes first run without changing preferences or invoking native actions', async () => {
  const { service, calls, persisted } = setupStore()
  await service.finishOnboarding(initial.preferences)
  assert.deepEqual(calls, ['save'])
  assert.deepEqual(persisted(), { ...initial.preferences, onboardingPending: false })
})
