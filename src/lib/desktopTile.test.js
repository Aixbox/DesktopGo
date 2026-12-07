import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { setImmediate as settle } from 'node:timers/promises'
import ts from 'typescript'

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function harness() {
  const cells = [],
    effects = [],
    reads = [],
    changes = []
  const focusListeners = new Set()
  let cursor = 0,
    notify,
    cleanup,
    detached = false
  const modules = {
    react: {
      useState(initial) {
        const index = cursor++
        if (!(index in cells)) cells[index] = initial
        return [
          cells[index],
          next => {
            cells[index] = next
          },
        ]
      },
      useRef(initial) {
        const index = cursor++
        if (!(index in cells)) cells[index] = { current: initial }
        return cells[index]
      },
      useCallback: callback => callback,
      useEffect(effect) {
        const index = cursor++
        if (index in cells) return
        cells[index] = true
        effects.push(effect)
      },
    },
    '@tauri-apps/api/event': {
      listen: async (_event, callback) => {
        notify = callback
        return () => {
          detached = true
        }
      },
    },
    './desktopTile': {
      DESKTOP_TILE_CHANGED_EVENT: 'desktopgo://desktop-tile-changed',
      getDesktopTileEnabled() {
        const read = deferred()
        reads.push(read)
        return read.promise
      },
      setDesktopTileEnabled(enabled) {
        const change = { enabled, ...deferred() }
        changes.push(change)
        return change.promise
      },
    },
  }
  const exports = {}
  const source = readFileSync(new URL('./useDesktopTileMode.ts', import.meta.url), 'utf8')
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports,
      console: { error() {} },
      window: {
        addEventListener: (_name, callback) => focusListeners.add(callback),
        removeEventListener: (_name, callback) => focusListeners.delete(callback),
      },
      require(name) {
        assert.ok(name in modules, `Unexpected module: ${name}`)
        return modules[name]
      },
    }
  )
  const render = () => {
    cursor = 0
    return exports.useDesktopTileMode()
  }
  render()
  cleanup = effects[0]()
  return {
    render,
    reads,
    changes,
    focusListeners,
    emit: payload => notify({ payload }),
    dispose: () => cleanup(),
    get detached() {
      return detached
    },
  }
}

test('a stale state read cannot overwrite a newer native mode event', async () => {
  const h = harness()
  await settle()
  h.emit(true)
  h.reads[0].resolve(false)
  await settle()
  assert.equal(h.render().desktopTileEnabled, true)
  h.dispose()
})

test('mode stays unchanged until native success and duplicate clicks issue one request', async () => {
  const h = harness()
  await settle()
  h.reads[0].resolve(false)
  await settle()
  const first = h.render().setDesktopTileMode(true)
  await h.render().setDesktopTileMode(true)
  assert.equal(h.changes.length, 1)
  assert.equal(h.changes[0].enabled, true)
  assert.equal(h.render().desktopTileEnabled, false)
  assert.equal(h.render().desktopTileBusy, true)
  h.changes[0].resolve(true)
  await first
  assert.equal(h.render().desktopTileEnabled, true)
  assert.equal(h.render().desktopTileBusy, false)
  h.dispose()
})

test('failed mode change refreshes actual mode and releases the pending button', async () => {
  const h = harness()
  await settle()
  h.reads[0].resolve(false)
  await settle()
  const failure = assert.rejects(h.render().setDesktopTileMode(true), /attach failed/)
  h.changes[0].reject(new Error('attach failed'))
  await settle()
  h.reads[1].resolve(false)
  await failure
  assert.equal(h.render().desktopTileEnabled, false)
  assert.equal(h.render().desktopTileBusy, false)
  h.dispose()
})

test('a delayed IPC reply cannot undo a later mode change from another window', async () => {
  const h = harness()
  await settle()
  h.reads[0].resolve(false)
  await settle()
  const change = h.render().setDesktopTileMode(true)
  h.emit(true)
  h.emit(false)
  h.changes[0].resolve(true)
  await change
  assert.equal(h.render().desktopTileEnabled, false)
  h.dispose()
})

test('unmount detaches listeners and ignores pending native state', async () => {
  const h = harness()
  await settle()
  h.dispose()
  h.reads[0].resolve(true)
  h.emit(true)
  await settle()
  assert.equal(h.detached, true)
  assert.equal(h.focusListeners.size, 0)
  assert.equal(h.render().desktopTileEnabled, false)
})
