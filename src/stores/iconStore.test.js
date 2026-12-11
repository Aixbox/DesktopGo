import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { create } from 'zustand'
import ts from 'typescript'
import * as types from '../types/index.ts'
import * as iconKey from '../lib/iconKey.ts'
import * as shellMenu from '../lib/shellContextMenu.ts'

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
  const { useIconStore: store } = loadModule({
    zustand: { create },
    '@tauri-apps/api/core': {
      invoke: (command, args) => {
        calls.push({ command, args })
        const handler = handlers[command]
        return handler ? handler(args, calls) : Promise.resolve([])
      },
    },
    '../types': types,
    '../lib/iconKey': iconKey,
    '../lib/windowGeometry': { waitForWindowGeometrySync: async () => {} },
    '../lib/shellContextMenu': shellMenu,
    '../lib/settingsStore': {},
    '../lib/customNamesStore': {
      loadCustomNames: async () => ({}),
      saveCustomNames: async () => {},
    },
  })
  return { store, calls }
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
