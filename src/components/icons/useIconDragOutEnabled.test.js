import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

function load(settings) {
  const source = readFileSync(new URL('./useIconDragOutEnabled.ts', import.meta.url), 'utf8')
  const exports = {}
  const react = { useSyncExternalStore: (subscribe, read) => ({ subscribe, read }) }
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  runInNewContext(code, { exports, require: name => (name === 'react' ? react : settings) })
  return exports.useIconDragOutEnabled()
}

const drain = () => new Promise(setImmediate)

test('the grid and menus share one subscription and ignore a stale initial value', async () => {
  const reads = Promise.withResolvers()
  let changes,
    registrations = 0,
    stops = 0
  const setting = load({
    getSetting: () => reads.promise,
    onSettingChange: async (key, notify) => {
      assert.equal(key, 'moveDroppedFiles')
      registrations++
      changes = notify
      return () => stops++
    },
  })
  const grid = [],
    menu = []
  const stopGrid = setting.subscribe(() => grid.push(setting.read()))
  const stopMenu = setting.subscribe(() => menu.push(setting.read()))
  await drain()
  assert.equal(registrations, 1)
  assert.equal(setting.read(), false)
  changes(true)
  changes(false)
  reads.resolve(true)
  await drain()
  assert.equal(setting.read(), false)
  stopGrid()
  changes(true)
  assert.deepEqual(grid, [true, false])
  assert.deepEqual(menu, [true, false, true])
  assert.equal(stops, 0)
  stopMenu()
  assert.equal(stops, 1)
  assert.equal(setting.read(), false)
})

test('a failed initial read keeps drag-out disabled until a valid change arrives', async () => {
  let changes
  const setting = load({
    getSetting: async () => {
      throw new Error('unavailable')
    },
    onSettingChange: async (_, notify) => {
      changes = notify
      return () => {}
    },
  })
  const stop = setting.subscribe(() => {})
  await drain()
  assert.equal(setting.read(), false)
  changes(true)
  assert.equal(setting.read(), true)
  stop()
})
