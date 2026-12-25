import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { createWebSettings, createWebTask } from '../../web/index.ts'
import { fixture } from './fixture.js'
import {
  createCategoryEditor,
  loadAiIconCategoryState,
  loadCategorySnapshot,
  saveAiIconCategoryState,
  saveCategorySnapshot,
} from '../../../../lib/aiIconCategories.ts'

const entry = name => ({ name, category: 'Tests' })
const edit = (...names) => ({ entries: names.map(entry), deletedBuiltinNames: [] })

function database(t) {
  globalThis.window = {}
  const db = { state: { ...edit(), labels: ['Empty'], revision: 0 }, writes: [], locks: 0 }
  const locks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  let held = false
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      async request(key, fn) {
        assert.equal(held, false, `unexpected lock reentry: ${key}`)
        held = true
        db.locks++
        try {
          return await fn()
        } finally {
          held = false
        }
      },
    },
  })
  t.after(() => {
    clearMocks()
    delete globalThis.window
    if (locks) Object.defineProperty(navigator, 'locks', locks)
    else delete navigator.locks
  })
  mockIPC(async (command, args) => {
    if (command === 'get_layout_payload') return JSON.stringify(db.state)
    if (command === 'get_builtin_icon_categories') return { entries: [entry('Steam')] }
    assert.equal(command, 'set_layout_payload')
    await Promise.resolve()
    db.beforeCAS?.()
    if (args.expectedRevision !== db.state.revision) throw '布局已更改，请重新预览。'
    db.writes.push(args.expectedRevision)
    db.state = JSON.parse(args.payload)
  })
  const data = new Map()
  const storage = {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: k => data.delete(k),
  }
  db.web = createWebSettings(storage)
  return db
}

test('RES-03: a same-WebView W06 read cannot lend its revision to an older editor or its queued edits', async t => {
  const db = database(t)
  const first = await loadAiIconCategoryState()
  const save = createCategoryEditor(first.revision)
  await saveCategorySnapshot({
    ...(await loadCategorySnapshot()),
    entries: [entry('A3')],
    deletedBuiltinNames: ['Steam'],
  })
  const webRead = await db.web.store.load()
  assert.equal(webRead.revision, 1)
  const pending = [save(edit('UI')), save(edit('UI2'))]
  await Promise.all(pending.map(p => assert.rejects(p, /conflict/)))
  await assert.rejects(saveAiIconCategoryState(edit('UI'), first.revision), /conflict/)
  assert.deepEqual(db.writes, [0])
  assert.deepEqual(db.state.entries, [entry('A3')])
  const fresh = await loadAiIconCategoryState()
  const refreshed = createCategoryEditor(fresh.revision)
  await refreshed({ ...fresh, entries: [...fresh.entries, entry('UI')] })
  assert.deepEqual(db.state.entries, [entry('A3'), entry('UI')])
  assert.deepEqual(db.state.labels, ['Empty'])
  assert.deepEqual(db.state.deletedBuiltinNames, ['Steam'])
})

test('RES-03: consecutive keystrokes serialize per editor, not across independent snapshots', async t => {
  const db = database(t)
  const save = createCategoryEditor((await loadAiIconCategoryState()).revision)
  const other = createCategoryEditor((await loadAiIconCategoryState()).revision)
  await Promise.all(['S', 'St', 'Steam'].map(name => save(edit(name))))
  await assert.rejects(other(edit('Stale')), /conflict/)
  assert.deepEqual(db.writes, [0, 1, 2])
  assert.deepEqual(db.state.entries, [entry('Steam')])
  assert.equal(db.locks, 0)
})

test('WEB-06: remember binds the cloned task snapshot even for a labels-only concurrent write', async t => {
  const db = database(t)
  const { context, request } = fixture()
  const task = await createWebTask(db.web, {
    context,
    signal: request.signal,
    current: () => true,
    purpose: 'classify',
    noWeb: true,
    items: [],
    categories: [],
    sessionRef: 'local',
  })
  await saveCategorySnapshot({ ...(await loadCategorySnapshot()), labels: ['Updated'] })
  const latest = await db.web.store.load()
  assert.equal((await db.web.remember('Steam', null, task.user)).reason, 'conflict')
  task.stop()
  const saved = await db.web.remember('Steam', null, latest)
  assert.equal(saved.ok, true)
  assert.equal(saved.value.revision, 2)
  assert.deepEqual(db.state.deletedBuiltinNames, ['Steam'])
  assert.deepEqual(db.state.labels, ['Updated'])
  assert.equal(db.locks, 2)
})

test('WEB-06: competing native write between read and CAS returns conflict without replay', async t => {
  const db = database(t)
  const task = await db.web.store.load()
  db.beforeCAS = () => {
    db.state = { ...db.state, entries: [entry('A3')], revision: 1 }
  }
  assert.equal((await db.web.remember('Web', 'Choice', task)).reason, 'conflict')
  assert.deepEqual(db.state.entries, [entry('A3')])
  assert.deepEqual(db.writes, [])
  assert.equal(db.locks, 1)
})
