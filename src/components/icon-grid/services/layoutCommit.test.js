import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { saveLayoutVersion, setLayoutHistoryPaused } from '../../layout-library/layoutLibrary'
import { encodeLayout } from './layoutCommit.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
const scopes = ['paged', 'scroll']
function content(key, revision) {
  return { items: [{ type: 'icon', key }], slots: [key], dockKeys: [], revision }
}
// Observe the writer boundary before debounce or per-scope history policy can
// hide a missing/duplicate notification. Only replace this store instance's port.
async function loadStore(name, realHistory) {
  const url = new URL(`./layoutStore.ts?pair-${encodeURIComponent(name)}`, import.meta.url).href
  if (realHistory) return { store: await import(url), history: [] }
  const source = `export const history = []
    export function recordAutoLayoutSnapshot(payload, scope) { history.push({payload, scope}) }
    export async function flushBackupHistory() {}`
  const port = `data:text/javascript,${encodeURIComponent(source)}#${encodeURIComponent(name)}`
  const { history } = await import(port)
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url && specifier === '../../layout-library/layoutLibrary')
        return { url: port, shortCircuit: true }
      return next(specifier, context)
    },
  })
  try {
    return { store: await import(url), history }
  } finally {
    hooks.deregister()
  }
}
async function harness(t, realHistory = false) {
  const { store, history } = await loadStore(t.name, realHistory)
  const keys = { paged: store.LAYOUT_KEY, scroll: store.SCROLL_LAYOUT_KEY }
  const state = {
    rows: new Map(),
    events: [],
    history,
    saved: [],
    writes: [],
    batches: [],
    beforeSingle: async () => {},
    beforeBatch: async () => {},
  }
  const baseline = () => scopes.map(scope => ({ scope, raw: state.rows.get(keys[scope]) ?? null }))
  globalThis.window = {}
  setLayoutHistoryPaused(false)
  mockIPC(async (command, args) => {
    switch (command) {
      case 'get_layout_payload':
        return state.rows.get(args.key) ?? null
      case 'set_layout_payload': {
        state.events.push('single')
        state.writes.push(args)
        await state.beforeSingle(args)
        state.rows.set(args.key, args.payload)
        return
      }
      case 'set_layout_payloads': {
        const { entries } = args
        assert.equal(entries.action, 'resetLayouts')
        state.events.push('pair')
        state.batches.push(entries)
        await state.beforeBatch(entries)
        for (const scope of scopes) {
          const { expected, payload } = entries[scope]
          const current = state.rows.get(keys[scope]) ?? null
          if (current !== (expected.state === 'present' ? expected.raw : null))
            throw Error('conflict')
          const next = store.parsePersistedLayoutStrict(payload, scope)
          assert.equal(next.revision, (current ? JSON.parse(current).revision : 0) + 1)
          assert.deepEqual(next.items, [])
          assert.deepEqual(next.placements, [])
        }
        for (const scope of scopes) state.rows.set(keys[scope], entries[scope].payload)
        return
      }
      case 'save_layout_version':
        state.saved.push(args)
        return
      default:
        throw Error(`Unexpected IPC ${command}`)
    }
  })
  t.after(async () => {
    try {
      await store.flushBackupLayouts()
    } finally {
      clearMocks()
      delete globalThis.window
    }
  })
  return { state, keys, baseline, store }
}

test('a single IPC commits both, including missing, before updating dedupe, history and next revisions', async t => {
  const { state, keys, baseline, store } = await harness(t)
  state.rows.set(keys.scroll, encodeLayout(content('工具🌿', 7)))
  const original = baseline()
  state.beforeBatch = async () => assert.deepEqual(state.history, [])
  await store.resetLayoutsIfCurrent(original)
  assert.deepEqual(state.events, ['pair'])
  assert.deepEqual(state.batches[0].paged.expected, { state: 'missing' })
  assert.equal(state.batches[0].scroll.expected.raw, original[1].raw)
  await store.flushBackupLayouts()
  assert.deepEqual(
    state.history,
    scopes.map(scope => ({ scope, payload: state.rows.get(keys[scope]) }))
  )
  assert.deepEqual(
    state.history.map(record => JSON.parse(record.payload).revision),
    [1, 8]
  )
  for (const scope of scopes) await store.writePersistedLayout(null, scope, undefined, false)
  assert.equal(state.writes.length, 0)
  for (const scope of scopes) await store.writePersistedLayout(content('new'), scope)
  assert.deepEqual(
    state.writes.map(w => JSON.parse(w.payload).revision),
    [2, 9]
  )
})

test('real history adapter persists both scopes on the source-aware A5 API, paged only on legacy', async t => {
  const { state, keys, baseline, store } = await harness(t, true)
  // Probe the independent A5 source-aware save contract against mock IPC, not
  // the number of history writes under test. An unknown payload shape fails.
  const payload = encodeLayout(content('fixture', 7))
  const source = { kind: 'current' }
  await saveLayoutVersion({ kind: 'saved', payload, source })
  assert.equal(state.saved.length, 1)
  const probe = state.saved.pop().payload
  const legacy = probe === payload
  if (!legacy) assert.deepEqual(probe, { raw: payload, source })
  state.rows.set(keys.scroll, payload)
  await store.resetLayoutsIfCurrent(baseline())
  await store.flushBackupLayouts()
  const expected = legacy ? ['paged'] : scopes
  assert.deepEqual(
    state.saved,
    expected.map(scope => ({
      scope,
      kind: 'auto',
      name: null,
      payload: state.rows.get(keys[scope]),
    }))
  )
})

test('rejects both when a second window edits the same revision at dispatch; does not cache reset or save history', async t => {
  const { state, keys, baseline, store } = await harness(t)
  for (const scope of scopes) {
    state.rows.set(keys[scope], encodeLayout(content('old', 4)))
    await store.readLayoutStrict(scope)
  }
  const original = baseline()
  state.beforeBatch = async () => {
    state.rows.set(keys.scroll, encodeLayout(content('manual', 4)))
  }
  await assert.rejects(store.resetLayoutsIfCurrent(original), /conflict/)
  assert.equal(state.rows.get(keys.paged), original[0].raw)
  assert.equal(state.rows.get(keys.scroll), encodeLayout(content('manual', 4)))
  await store.flushBackupLayouts()
  assert.deepEqual(state.history, [])
  assert.deepEqual(state.saved, [])
  await store.writePersistedLayout(null, 'paged', undefined, false)
  assert.equal(state.writes.length, 1)
  assert.equal(JSON.parse(state.writes[0].payload).revision, 5)
})

test('queued pair waits for both predecessors and holds both tails until IPC resolves', async t => {
  const { state, keys, baseline, store } = await harness(t)
  const first = Promise.withResolvers(),
    second = Promise.withResolvers(),
    pair = Promise.withResolvers()
  state.beforeSingle = ({ key }) => (key === keys.paged ? first.promise : second.promise)
  const previous = scopes.map(scope => store.writePersistedLayout(content(scope), scope))
  await tick()
  assert.equal(state.writes.length, 2)
  const expected = baseline().map(({ scope }) => ({
    scope,
    raw: state.writes.find(w => w.key === keys[scope]).payload,
  }))
  state.beforeBatch = () => pair.promise
  const reset = store.resetLayoutsIfCurrent(expected)
  expected[0].raw = 'caller changed after enqueue'
  const later = scopes.map(scope => store.writePersistedLayout(content('after'), scope))
  first.resolve()
  await tick()
  assert.deepEqual(state.events, ['single', 'single'])
  second.resolve()
  await Promise.all(previous)
  await tick()
  assert.deepEqual(state.events, ['single', 'single', 'pair'])
  pair.resolve()
  await reset
  await Promise.all(later)
  assert.deepEqual(state.events, ['single', 'single', 'pair', 'single', 'single'])
  assert.deepEqual(
    state.writes.slice(-2).map(w => JSON.parse(w.payload).revision),
    [3, 3]
  )
})

test('malformed, duplicate, legacy and damaged approved snapshots never reach write IPC', async t => {
  const { state, baseline, store } = await harness(t)
  const current = baseline()
  for (const input of [[], [current[0], current[0]], [...current, current[1]]])
    await assert.rejects(store.resetLayoutsIfCurrent(input))
  for (const raw of [
    'broken',
    JSON.stringify({ version: 9, items: [], slots: [], dockKeys: [] }),
    encodeLayout(content('old', 3)).replace('old', 'changed'),
  ]) {
    await assert.rejects(store.resetLayoutsIfCurrent([current[0], { scope: 'scroll', raw }]))
  }
  assert.deepEqual(state.events, [])
  assert.deepEqual(state.history, [])
})
