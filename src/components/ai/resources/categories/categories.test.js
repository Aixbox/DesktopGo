import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import {
  loadCategorySnapshot,
  saveCategorySnapshot,
  saveAiIconCategoryState,
  loadAiIconCategoryState,
} from '../../../../lib/aiIconCategories.ts'
import { fixture } from './fixture.js'

const correct = { op: 'correct', category: '其他', ids: ['steam', 'db'] }
test('RES-03: W00 draft + W02 approvals, batch name rules, no layout writes, undo preserves later edits', async () => {
  const f = fixture(),
    icons = structuredClone(f.icons)
  const p = await f.create(await f.run(correct))
  assert.equal(f.state.revision, 0)
  assert.equal((await f.open().submit(p, f.request)).reason, 'confirmation-required')
  assert.equal((await f.confirm(p)).value?.state, 'applied')
  assert.equal((await f.confirm(p)).value?.state, 'applied')
  assert.equal(f.state.revision, 1)
  assert.equal(f.state.entries.length, 2)
  f.state.entries.push({ name: 'New', category: 'New' })
  f.state.revision++
  assert.equal((await f.confirm(p, 'undo')).value?.state, 'undone')
  assert.deepEqual(f.state.entries, [{ name: 'New', category: 'New' }])
  assert.deepEqual(f.icons, icons)
  assert.equal(f.calls.filter(s => s === 'write').length, 2)
})

test('RES-03: empty label survives, rename and merge reuse existing label, deleting a category tombstones its rules', async () => {
  const f = fixture()
  await f.apply({ op: 'create', category: '娱乐' })
  assert.deepEqual(f.state.labels, ['娱乐'])
  await f.apply({ op: 'rename', category: '娱乐', to: '休闲' })
  await f.apply({ op: 'merge', category: '游戏', to: '休闲' })
  assert.equal(f.state.entries[0].category, '休闲')
  await f.apply({ op: 'delete', category: '休闲' })
  assert.deepEqual(f.state.deletedBuiltinNames, ['Steam'])
  assert.deepEqual(f.state.labels, [])
  assert.equal((await f.run(correct)).reason, 'protected')
  await f.apply({ op: 'restore', category: '游戏', ids: ['steam'] })
  assert.deepEqual(f.state.deletedBuiltinNames, [])
})

test('RES-03: W06 honors corrections and deleted custom and built-in names without web requests', async () => {
  const f = fixture()
  const cache = 'desktopgo.web.v1.cache:'
  const cached = JSON.stringify({ '["Steam"]': 1, '["DBeaver"]': 2, '["Kept"]': 3 })
  f.data.set(cache, cached)
  await f.apply(correct)
  assert.deepEqual(JSON.parse(f.data.get(cache)), { '["Kept"]': 3 })
  f.data.set(cache, cached)
  assert.deepEqual(
    (await f.evidence()).evidence.map(e => e.categoryId),
    ['other', 'other']
  )
  await f.apply({ op: 'forget', ids: ['steam', 'db'] })
  assert.deepEqual(JSON.parse(f.data.get(cache)), { '["Kept"]': 3 })
  const after = await f.evidence()
  assert.deepEqual(after.queries, [])
  assert.deepEqual(
    after.evidence.map(e => e.origin),
    ['uncertain', 'uncertain']
  )
  assert.deepEqual(
    f.calls.filter(x => x.startsWith('invalidate:')),
    ['invalidate:Steam', 'invalidate:DBeaver', 'invalidate:Steam', 'invalidate:DBeaver']
  )
  assert.ok(!f.calls.includes('search'))
})

test('RES-03: reject stale drafts, changed targets, ambiguous commands, tampered private payloads and changed undo values', async () => {
  const f = fixture()
  assert.equal((await f.run({ ...correct, layout: 'delete' })).reason, 'invalid')
  assert.equal((await f.run({ ...correct, ids: ['db', 'db'] })).reason, 'invalid')
  assert.equal((await f.run({ ...correct, category: 'C:/private' })).reason, 'invalid')
  const p = await f.create(await f.run(correct))
  f.state.revision++
  assert.equal((await f.confirm(p)).reason, 'conflict')
  const q = await f.create(await f.run(correct))
  f.icons[0].name = 'Other'
  assert.equal((await f.confirm(q)).reason, 'conflict')
  const r = await f.create(await f.run(correct))
  const k = [...f.data.keys()].find(k => k.endsWith(r.diffs[0].id))
  f.data.set(k, f.data.get(k).replace('Other', 'Changed'))
  assert.equal((await f.confirm(r)).reason, 'conflict')
  assert.equal(f.calls.includes('write'), false)
  const plan = await f.apply(correct)
  f.state.entries[0].category = 'Later'
  assert.equal((await f.confirm(plan, 'undo')).reason, 'conflict')
})

test('RES-03: lost CAS reply matched once, failure before write leaves user layer unchanged', async () => {
  const f = fixture(),
    write = f.ports.write
  f.ports.write = async next => {
    await write(next)
    throw Error('lost reply')
  }
  await f.apply(correct)
  assert.equal(f.state.revision, 1)
  const before = structuredClone(f.state)
  f.ports.invalidate = () => {
    throw Error('cache unavailable')
  }
  const plan = await f.create(await f.run({ op: 'forget', ids: ['steam'] }))
  assert.equal((await f.confirm(plan)).ok, false)
  assert.deepEqual(f.state, before)
})

test('RES-03: actual category adapter uses only category KV, carries a W06 revision and preserves SQLite CAS', async () => {
  globalThis.window = {}
  let raw = JSON.stringify({ entries: [] })
  const keys = new Set()
  mockIPC((command, args) => {
    keys.add(args.key)
    if (command === 'get_layout_payload') return raw
    assert.equal(command, 'set_layout_payload')
    if (args.expectedRevision !== (JSON.parse(raw).revision ?? 0)) throw Error('conflict')
    raw = args.payload
  })
  try {
    const old = await loadCategorySnapshot()
    await saveCategorySnapshot({ ...old, labels: ['new'] })
    await assert.rejects(saveCategorySnapshot(old), /conflict/)
    const state = { entries: [{ name: 'Test', category: 'new' }], deletedBuiltinNames: [] }
    await saveAiIconCategoryState(state, 1)
    assert.deepEqual(await loadAiIconCategoryState(), { ...state, revision: 2 })
    assert.deepEqual((await loadCategorySnapshot()).labels, ['new'])
    await saveCategorySnapshot(await loadCategorySnapshot())
    await assert.rejects(saveAiIconCategoryState(state, 2), /conflict/)
    await assert.rejects(saveAiIconCategoryState(state), /conflict/)
    assert.equal(keys.size, 1)
  } finally {
    clearMocks()
    delete globalThis.window
  }
})
