import * as iconLibrary from '../lib/iconLibrary.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { create } from 'zustand'
import ts from 'typescript'
import * as types from '../types/index.ts'
import * as iconKey from '../lib/iconKey.ts'
import * as shellMenu from '../lib/shellContextMenu.ts'
import { createHiddenAccess, HIDDEN_PATH } from '../lib/hiddenIcons.ts'

const icon = {
  id: 'stable-id',
  name: 'App',
  path: 'C:\\Apps\\App.lnk',
  target_path: 'C:\\Apps\\App.exe',
  icon_base64: 'artwork',
  item_type: 'shortcut',
  origin: 'import',
}

const invalidIcon = {
  id: icon.id,
  name: icon.name,
  path: icon.path,
  target_path: icon.target_path,
  reason: 'target_missing',
  hidden: false,
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function assertStateEqual(actual, expected) {
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected)
}

function createStoreHarness(handlers = {}) {
  const calls = []
  const invoke = (command, args) => {
    calls.push({ command, args })
    const handler = handlers[command]
    const response = handler ? handler(args, calls) : Promise.resolve([])
    return response.then(value =>
      command === 'get_icons' && Array.isArray(value)
        ? { revision: 'initial', order: value.map(icon => icon.id), changed: value }
        : value
    )
  }
  const hiddenIcons = createHiddenAccess(invoke)
  const { useIconStore: store, subscribeToAppLaunch } = loadModule({
    zustand: { create },
    '@tauri-apps/api/core': { invoke },
    '../lib/hiddenIcons': { hiddenIcons, HIDDEN_PATH },
    '../types': types,
    '../lib/iconLibrary': iconLibrary,
    '../lib/iconKey': iconKey,
    '../lib/windowGeometry': { waitForWindowGeometrySync: async () => {} },
    '../lib/shellContextMenu': shellMenu,
    '../lib/settingsStore': {},
    '../lib/customNamesStore': {
      loadCustomNames: async () => ({}),
      saveCustomNames: async () => {},
    },
  })
  return { store, calls, subscribeToAppLaunch, hiddenIcons }
}

function loadModule(modules) {
  const source = readFileSync(new URL('./iconStore.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  const exports = {}
  runInNewContext(compiled, {
    exports,
    console,
    require: name => {
      assert.ok(name in modules, `Missing test dependency: ${name}`)
      return modules[name]
    },
  })
  return exports
}

test('launch feedback uses the displayed name before the window operation finishes', async () => {
  const toggle = deferred()
  const { store, calls, subscribeToAppLaunch } = createStoreHarness({
    toggle_window: () => toggle.promise,
  })
  store.setState({ icons: [icon], customNames: { [icon.path]: '编辑器' } })
  const events = []
  const unsubscribe = subscribeToAppLaunch((name, request) => events.push({ name, request }))
  const launch = store.getState().launchApp(icon.path)
  assert.equal(events[0].name, '编辑器')
  assert.deepEqual(
    calls.map(call => call.command),
    ['toggle_window']
  )
  toggle.resolve()
  await Promise.all([events[0].request, launch])
  assertStateEqual(calls[1], { command: 'launch_app', args: { path: icon.path } })

  unsubscribe()
  await store.getState().launchApp(icon.path)
  assert.equal(events.length, 1)
})

test('invalid icons and paths outside the library do not announce an icon launch', async () => {
  const { store, calls, subscribeToAppLaunch } = createStoreHarness()
  store.setState({ icons: [icon], invalidIcons: { [icon.id]: invalidIcon } })
  const names = []
  subscribeToAppLaunch(name => names.push(name))
  await assert.rejects(store.getState().launchApp(icon.path), /invalid icon/)
  assert.equal(calls.length, 0)
  await store.getState().launchApp('C:\\Documents\\report.txt')
  assert.deepEqual(names, [])
})

test('fetch keeps the invalid snapshot visible until the successful background scan replaces it', async () => {
  const iconsRequest = deferred()
  const scanRequest = deferred()
  const { store, calls } = createStoreHarness({
    get_icons: () => iconsRequest.promise,
    scan_invalid_icons: () => scanRequest.promise,
  })
  store.setState({ icons: [icon], invalidIcons: { [icon.id]: invalidIcon } })

  const fetch = store.getState().fetchIcons()
  assertStateEqual(store.getState().invalidIcons, { [icon.id]: invalidIcon })
  iconsRequest.resolve([icon])
  await fetch

  assert.deepEqual(
    calls.map(call => call.command),
    ['get_icons', 'scan_invalid_icons']
  )
  assertStateEqual(store.getState().invalidIcons, { [icon.id]: invalidIcon })
  scanRequest.resolve([])
  await new Promise(resolve => setImmediate(resolve))
  assertStateEqual(store.getState().invalidIcons, {})
})

test('a failed invalid scan preserves the last successful snapshot', async () => {
  const { store } = createStoreHarness({
    scan_invalid_icons: async () => {
      throw new Error('scan failed')
    },
  })
  const errors = []
  const originalError = console.error
  console.error = (...args) => errors.push(args)
  store.setState({ invalidIcons: { [icon.id]: invalidIcon } })
  try {
    await store.getState().scanInvalidIcons()
  } finally {
    console.error = originalError
  }

  assertStateEqual(store.getState().invalidIcons, { [icon.id]: invalidIcon })
  assert.match(errors[0][1].message, /scan failed/)
})

test('repeated focus skips duplicate scans and a changed delta preserves unchanged icon objects', async () => {
  const second = { ...icon, id: 'second' }
  const added = { ...icon, id: 'third' }
  const edits = [
    { revision: 'r1', order: [icon.id, second.id], changed: [icon, second] },
    null,
    { revision: 'r2', order: [added.id, icon.id], changed: [added] },
  ]
  const { store, calls } = createStoreHarness({ get_icons: async () => edits.shift() })
  await store.getState().fetchIcons()
  await new Promise(resolve => setImmediate(resolve))
  const saved = store.getState().icons
  await store.getState().fetchIcons('ifChanged')
  assert.equal(store.getState().icons, saved)
  assert.equal(calls.at(-1).args.onlyIfChanged, true)
  assert.equal(calls.at(-1).args.revision, 'r1')
  assert.equal(calls.filter(call => call.command === 'scan_invalid_icons').length, 1)
  await store.getState().fetchIcons('ifChanged')
  assert.equal(store.getState().icons[1], icon)
  assert.deepEqual(store.getState().icons, [added, icon])
})

test('a late get_icons response cannot replace a newer icon snapshot or start another scan', async () => {
  const firstIcons = deferred()
  const secondIcons = deferred()
  let getIconsCount = 0
  const { store, calls } = createStoreHarness({
    get_icons: () => (++getIconsCount === 1 ? firstIcons.promise : secondIcons.promise),
    scan_invalid_icons: async () => [invalidIcon],
  })
  store.setState({ invalidIcons: { [icon.id]: invalidIcon } })

  const firstFetch = store.getState().fetchIcons()
  const secondFetch = store.getState().fetchIcons()
  const newerIcon = { ...icon, id: 'newer-id' }
  secondIcons.resolve([newerIcon])
  await secondFetch
  await new Promise(resolve => setImmediate(resolve))
  firstIcons.resolve([icon])
  await firstFetch

  assert.deepEqual(store.getState().icons, [newerIcon])
  assertStateEqual(store.getState().invalidIcons, { [icon.id]: invalidIcon })
  assert.equal(calls.filter(call => call.command === 'scan_invalid_icons').length, 1)
})

test('a scan from before the latest icon request cannot publish over its snapshot', async () => {
  const firstScan = deferred()
  const latestScan = deferred()
  let scanCount = 0
  const { store } = createStoreHarness({
    get_icons: async () => [icon],
    scan_invalid_icons: () => (++scanCount === 1 ? firstScan.promise : latestScan.promise),
  })
  store.setState({ invalidIcons: { [icon.id]: invalidIcon } })

  const oldScan = store.getState().scanInvalidIcons()
  const fetch = store.getState().fetchIcons()
  await fetch
  firstScan.resolve([])
  await oldScan
  assertStateEqual(store.getState().invalidIcons, { [icon.id]: invalidIcon })

  latestScan.resolve([invalidIcon])
  await new Promise(resolve => setImmediate(resolve))
  assertStateEqual(store.getState().invalidIcons, { [icon.id]: invalidIcon })
})

test('the hidden entry prompts on every activation without toggling the window or launching a path', async () => {
  const { store, calls, hiddenIcons } = createStoreHarness({
    hidden_password_configured: async () => true,
    unlock_hidden_icons: async () => 'grant',
  })
  await store.getState().launchApp(HIDDEN_PATH)
  assert.equal(hiddenIcons.snapshot().prompt, 'unlock')
  await hiddenIcons.submit({ password: '000123' })
  hiddenIcons.lock()
  await store.getState().launchApp(HIDDEN_PATH)
  assert.equal(hiddenIcons.snapshot().prompt, 'unlock')
  assert.equal(hiddenIcons.snapshot().access, undefined)
  assert.deepEqual(
    calls.map(call => call.command),
    [
      'hidden_password_configured',
      'unlock_hidden_icons',
      'lock_hidden_icons',
      'hidden_password_configured',
    ]
  )
})

test('cancelling first setup preserves single and bulk icons and selection', async () => {
  const { store, calls, hiddenIcons } = createStoreHarness({
    hide_icons: async () => Promise.reject('hidden_password_required'),
  })
  store.setState({ icons: [icon], selectedIconKeys: [icon.id], selectionMode: true })
  for (const run of [() => store.getState().hideIcon(icon), store.getState().hideSelectedIcons]) {
    const result = run()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(hiddenIcons.snapshot().prompt, 'setupHide')
    hiddenIcons.lock()
    await result
    assert.deepEqual(store.getState().icons, [icon])
    assert.deepEqual(store.getState().selectedIconKeys, [icon.id])
  }
  assert.deepEqual(
    calls.map(call => call.command),
    ['hide_icons', 'hide_icons']
  )
})
