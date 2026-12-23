import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test, { after } from 'node:test'
import ts from 'typescript'

// Exercise the actual migration and appearance read path with only native storage mocked.
const storeKey = Symbol.for('desktopgo.folder-material-test-store')
const moduleUrl = source => `data:text/javascript,${encodeURIComponent(source)}`
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@tauri-apps/plugin-store') {
      return {
        url: moduleUrl(`export class LazyStore {
          constructor(path) {
            const storage = globalThis[Symbol.for('desktopgo.folder-material-test-store')]
            storage.path = path
            return storage
          }
        }`),
        shortCircuit: true,
      }
    }
    if (specifier === '@tauri-apps/api/core') {
      return { url: moduleUrl('export const invoke = () => {};'), shortCircuit: true }
    }
    if (specifier === '@/types') {
      return nextResolve(new URL('../types/index.ts', import.meta.url).href, context)
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith(new URL('./settingsStore.ts', import.meta.url).href)) {
      const source = readFileSync(new URL(url), 'utf8')
      return {
        format: 'module',
        source: ts.transpileModule(source, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText,
        shortCircuit: true,
      }
    }
    return nextLoad(url, context)
  },
})

after(() => {
  hooks.deregister()
  delete globalThis[storeKey]
})

test('first launch and reset use the current edition shortcut and store', async t => {
  const saved = new Map()
  globalThis[storeKey] = {
    get: key => saved.get(key),
    set: (key, value) => saved.set(key, value),
    keys: () => [...saved.keys()],
  }
  t.after(() => delete globalThis.window)
  for (const [shortcut, searchShortcut, storeDir] of [
    ['Ctrl+Space', 'Alt+Space', ''],
    ['Ctrl+Alt+Space', 'Ctrl+Alt+Shift+Space', ''],
    ['Ctrl+Shift+Space', 'Alt+Shift+Space', 'C:/AppData/com.aixbox.desktopgo/dev'],
  ]) {
    saved.clear()
    globalThis.window = { __DESKTOPGO_DEFAULTS__: { shortcut, searchShortcut, storeDir } }
    const settings = await import(`./settingsStore.ts?shortcut=${shortcut}`)
    assert.equal(
      globalThis[storeKey].path,
      storeDir ? `${storeDir}/settings.json` : 'settings.json'
    )
    assert.equal(await settings.getSetting('onboardingPending'), true)
    assert.equal(await settings.getSetting('drawerModeEnabled'), true)
    assert.equal(await settings.getSetting('launchpadShortcut'), shortcut)
    assert.equal(settings.DEFAULT_LAUNCHPAD_SHORTCUT, shortcut)
    assert.equal(saved.get('launchpadShortcut'), shortcut)
    assert.equal(await settings.getSetting('searchShortcut'), searchShortcut)
    assert.equal(settings.DEFAULT_SEARCH_SHORTCUT, searchShortcut)
    assert.equal(saved.get('searchShortcut'), searchShortcut)
  }
})

test('onboarding survives installer defaults and interrupted setup, but skips upgrades', async () => {
  const saved = new Map([
    ['language', 'en'],
    ['launchpadShortcut', 'control+Space'],
    ['searchShortcut', 'alt+Space'],
  ])
  globalThis[storeKey] = {
    get: key => saved.get(key),
    set: (key, value) => saved.set(key, value),
    keys: () => [...saved.keys()],
  }
  const installed = await import('./settingsStore.ts?installed')
  assert.equal(await installed.getSetting('onboardingPending'), true)
  assert.equal(await installed.getSetting('language'), 'en')
  assert.equal(await installed.getSetting('searchShortcut'), 'alt+Space')

  const interrupted = await import('./settingsStore.ts?interrupted')
  assert.equal(await interrupted.getSetting('onboardingPending'), true)
  await interrupted.setSetting('onboardingPending', false)
  const completed = await import('./settingsStore.ts?completed')
  assert.equal(await completed.getSetting('onboardingPending'), false)

  saved.delete('onboardingPending')
  saved.delete('searchShortcut')
  saved.set('launchpadShortcut', 'alt+Space')
  const upgraded = await import('./settingsStore.ts?upgrade')
  assert.equal(await upgraded.getSetting('onboardingPending'), false)
  assert.equal(await upgraded.getSetting('launchpadShortcut'), 'alt+Space')
  assert.equal(await upgraded.getSetting('searchShortcut'), 'Alt+Space')
  await upgraded.setSetting('searchShortcut', 'alt+KeyS')
  const reopened = await import('./settingsStore.ts?dual-shortcuts')
  assert.equal(await reopened.getSetting('searchShortcut'), 'alt+KeyS')
  assert.equal(await reopened.getSetting('launchpadShortcut'), 'alt+Space')
  saved.set('searchShortcut', false)
  const repaired = await import('./settingsStore.ts?repair-search-shortcut')
  assert.equal(await repaired.getSetting('searchShortcut'), 'Alt+Space')
  assert.equal(await repaired.getSetting('launchpadShortcut'), 'alt+Space')
})

test('removing and re-adding the hidden entry preserves its independent appearance across restarts', async () => {
  const saved = new Map([['showHiddenIconsEntry', true]])
  globalThis[storeKey] = {
    get: key => saved.get(key),
    set: (key, value) => saved.set(key, value),
    keys: () => [...saved.keys()],
  }
  const settings = await import('./settingsStore.ts?entry-upgrade')
  assert.deepEqual(await settings.getSetting('hiddenIconsEntryAppearance'), {})
  assert.equal(await settings.getSetting('showHiddenIconsEntry'), true)
  const custom = { name: 'Vault', image: 'data:image/png;base64,AAAA', text: 'V' }
  await settings.setSetting('hiddenIconsEntryAppearance', custom)
  await settings.setSetting('showHiddenIconsEntry', false)
  const reopened = await import('./settingsStore.ts?entry-reopen')
  assert.equal(await reopened.getSetting('showHiddenIconsEntry'), false)
  await reopened.setSetting('showHiddenIconsEntry', true)
  assert.deepEqual(await reopened.getSetting('hiddenIconsEntryAppearance'), custom)

  saved.set('hiddenIconsEntryAppearance', { image: 'file:///other' })
  const repaired = await import('./settingsStore.ts?entry-repair')
  assert.deepEqual(await repaired.getSetting('hiddenIconsEntryAppearance'), {})
  assert.equal(await repaired.getSetting('showHiddenIconsEntry'), true)
})

test('drawer mode defaults on, preserves an explicit opt-out and repairs invalid values', async () => {
  const saved = new Map([
    ['settingsVersion', 19],
    ['dockEnabled', false],
    ['launchpadGridViewMode', 'scroll'],
  ])
  globalThis[storeKey] = {
    get: key => saved.get(key),
    set: (key, value) => saved.set(key, value),
    keys: () => [...saved.keys()],
  }
  const settings = await import('./settingsStore.ts?drawer-upgrade')
  assert.equal(await settings.getSetting('drawerModeEnabled'), true)
  assert.equal(saved.get('drawerModeEnabled'), true)
  assert.equal(saved.get('dockEnabled'), false)
  assert.equal(saved.get('launchpadGridViewMode'), 'scroll')

  await settings.setSetting('drawerModeEnabled', false)
  const reopened = await import('./settingsStore.ts?drawer-reopen')
  assert.equal(await reopened.getSetting('drawerModeEnabled'), false)
  saved.set('drawerModeEnabled', 'false')
  assert.equal(await reopened.getSetting('drawerModeEnabled'), true)
  const repaired = await import('./settingsStore.ts?drawer-repair')
  assert.equal(await repaired.getSetting('drawerModeEnabled'), true)
  assert.equal(saved.get('drawerModeEnabled'), true)
})

test('folder material migrates, persists and restores through saved appearance', async () => {
  const saved = new Map([
    ['settingsVersion', 15],
    ['launchpadGridViewMode', 'scroll'],
    ['windowMode', 'large'],
    ['launchpadLabelTone', 'black'],
  ])
  let rejectWrite = false
  globalThis[storeKey] = {
    get: async key => saved.get(key),
    set: async (key, value) => {
      if (rejectWrite) throw new Error('disk unavailable')
      saved.set(key, value)
    },
    keys: async () => [...saved.keys()],
    delete: async key => saved.delete(key),
  }
  const settings = await import('./settingsStore.ts')
  const { getSavedAppearance } = await import('./appearance.ts')
  assert.equal(await settings.getSetting('folderMaterial'), 'glass')
  assert.equal(saved.get('folderMaterial'), 'glass')
  assert.equal(saved.get('settingsVersion'), 20)
  assert.equal(await settings.getSetting('moveDroppedFiles'), false)
  assert.equal(await settings.getSetting('hideOnIconDragOut'), false)
  assert.equal(await settings.getSetting('windowMode'), 'large')
  assert.equal(await settings.getSetting('launchpadGridViewMode'), 'scroll')
  assert.equal(await settings.getSetting('launchpadLabelTone'), 'black')

  await settings.setSetting('folderMaterial', 'coloros')
  await settings.setSetting('hideOnIconDragOut', true)
  assert.equal((await getSavedAppearance()).folderMaterial, 'coloros')
  const reopened = await import('./settingsStore.ts?reopened')
  assert.equal(await reopened.getSetting('hideOnIconDragOut'), true)
  assert.equal(await reopened.getSetting('moveDroppedFiles'), false)
  assert.equal(await reopened.getSetting('folderMaterial'), 'coloros')
  assert.equal(await reopened.getSetting('launchpadGridViewMode'), 'scroll')

  rejectWrite = true
  await assert.rejects(settings.setSetting('folderMaterial', 'glass'), /disk unavailable/)
  assert.equal((await getSavedAppearance()).folderMaterial, 'coloros')
  rejectWrite = false
  await settings.setSetting('folderMaterial', 'glass')
  assert.equal((await getSavedAppearance()).folderMaterial, 'glass')

  saved.set('folderMaterial', 'unsupported')
  const repaired = await import('./settingsStore.ts?invalid-value')
  assert.equal(await repaired.getSetting('folderMaterial'), 'glass')
  assert.equal(saved.get('folderMaterial'), 'glass')
})
