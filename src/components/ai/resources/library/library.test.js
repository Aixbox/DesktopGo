import test from 'node:test'
import assert from 'node:assert/strict'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { createCapabilityRegistry, success } from '../../contracts/index.ts'
import { createPlanCoordinator } from '../../plans/index.ts'
import { LAYOUT_KEY, SCROLL_LAYOUT_KEY } from '../../../icon-grid/services/layoutStore.ts'
import {
  setLayoutHistoryPaused,
  recordAutoLayoutSnapshot,
  flushBackupHistory,
} from '../../../layout-library/layoutLibrary.ts'
import {
  adaptVersion,
  compareLayouts,
  impactText,
  readVersion,
  saveNamed,
} from '../../../layout-library/versions.ts'
import {
  actions,
  libraryCoverage,
  libraryPorts,
  libraryContext,
  loadLibrarySnapshot,
  buildLibraryPipeline,
  registerLibraryCapabilities,
} from './index.ts'

function layout(mode, ids = ['a', 'b']) {
  return {
    version: 9,
    items: ids.map(key => ({ type: 'icon', key })),
    slots: [...ids, null, null],
    dockKeys: [],
    geometryKey: 'medium:medium:true',
    columns: 2,
    pageSize: 4,
    ...(mode === 'scroll'
      ? { scrollGroups: [{ id: 'g', icon: 'grid', name: 'Work', itemIds: ids }] }
      : {}),
  }
}
async function fixture(t, mode = 'paged') {
  globalThis.window = {}
  setLayoutHistoryPaused(true)
  t.after(() => {
    clearMocks()
    delete globalThis.window
    setLayoutHistoryPaused(false)
  })
  const db = new Map([
    [LAYOUT_KEY, JSON.stringify(layout('paged'))],
    [SCROLL_LAYOUT_KEY, JSON.stringify(layout('scroll'))],
  ])
  const versions = new Map(),
    writes = []
  let count = 0
  const add = (scope, kind, name, payload) => {
    const id = `v${++count}`
    const row = { scope, id, revision: 0, kind, name, createdAt: 10, payload }
    versions.set(id, row)
    return row
  }
  const first = add(mode, 'saved', 'Work', JSON.stringify(layout(mode, ['b', 'a'])))
  const fail = {}
  mockIPC((cmd, args) => {
    if (fail[cmd]) throw new Error('failed')
    const { key, id, expected, scope, name, payload } = args
    const row = versions.get(id)
    if (cmd === 'get_layout_payload') return db.get(key) ?? null
    if (cmd === 'get_layout_version') return structuredClone(row ?? null)
    if (cmd === 'list_layout_versions')
      return [...versions.values()].filter(v => v.scope === scope).map(({ payload, ...v }) => v)
    writes.push(cmd)
    if (cmd === 'set_layout_payload') {
      assert.equal(args.expectedRevision, JSON.parse(db.get(key)).revision ?? 0)
      db.set(key, payload)
      return
    }
    if (cmd === 'save_layout_version') {
      if (payload.source?.kind === 'current')
        assert.equal(payload.raw, db.get(scope === 'scroll' ? SCROLL_LAYOUT_KEY : LAYOUT_KEY))
      if (payload.source?.kind === 'version')
        assert.equal(payload.raw, versions.get(payload.source.id).payload)
      return add(scope, args.kind, name, payload.raw ?? payload)
    }
    assert.equal(row.kind, 'saved')
    assert.deepEqual(expected, { scope: row.scope, revision: row.revision })
    if (cmd === 'rename_layout_version') {
      row.name = name
      row.revision++
      return
    }
    assert.equal(cmd, 'delete_layout_version')
    versions.delete(id)
  })
  const context = {
    source: 'chat',
    callerId: 'local',
    sessionId: 's',
    taskId: 't',
    layoutMode: mode,
    containerId: null,
    selectedIds: [],
    locked: false,
    baseline: 'base',
    mode: 'collaborate',
    authorizationVersion: 1,
    scope: {
      allowedIds: [`library:${mode}`, 'a', 'b', 'g', 'v1', 'v2', 'v3', 'v4', 'gone'],
      protectedIds: [],
      operations: actions,
    },
  }
  const icons = ['a', 'b'].map(id => ({ id, name: id, item_type: 'app' }))
  let state
  const reload = async () => {
    state = await loadLibrarySnapshot(context, icons, context.versionRevision)
  }
  await reload()
  const read = () => state
  const authority = {
    now: () => 0,
    current: () => success({ callerId: 'local', version: 1, scope: context.scope, expiresAt: 10 }),
    consume: () => success(null),
  }
  const registry = createCapabilityRegistry(authority)
  let journal = { version: 1, revision: 0, records: [] }
  const storage = {
    read: async () => structuredClone(journal),
    write: async next => {
      journal = structuredClone(next)
    },
  }
  const pipeline = buildLibraryPipeline(read, async () => ({
    columns: 2,
    rows: 2,
    width: 300,
    height: 300,
    geometryKey: 'medium:medium:true',
  }))
  const open = () =>
    createPlanCoordinator({ authority, ...libraryPorts(read, storage) }, { storage, pipeline })
  const plans = open()
  registerLibraryCapabilities(registry, read, plans)
  const request = {
    context,
    signal: new AbortController().signal,
    callId: 'call',
    confirmation: null,
  }
  const run = (id, args = {}) => registry.execute({ id, version: 1, args }, request)
  const plan = async (id, args) => {
    const result = await run(id, args)
    assert.equal(result.ok, true, JSON.stringify(result))
    return (await plans.get(result.value)).value
  }
  const confirm = (p, direction = 'submit') =>
    open().confirm(p, request, p.confirmations, direction)
  return {
    context,
    add,
    versions,
    db,
    writes,
    first,
    fail,
    run,
    plan,
    confirm,
    reload,
    request,
    authority,
    plans,
  }
}

for (const mode of ['paged', 'scroll'])
  test(`LIB-01 ${mode}: library.list, library.save, library.copy, library.rename, library.delete require W02, restart undo`, async t => {
    const f = await fixture(t, mode)
    const before = structuredClone(f.db)
    assert.equal((await f.run('library.list')).value.versions.length, 1)
    const save = await f.plan('library.save', { name: 'Desk' })
    assert.deepEqual(f.writes, [])
    assert.equal((await f.plans.submit(save, f.request)).reason, 'confirmation-required')
    assert.equal((await f.confirm(save)).ok, true)
    assert.equal(f.versions.get('v2').scope, mode)
    await f.confirm(save)
    assert.deepEqual(f.writes, ['save_layout_version'])
    assert.equal((await f.confirm(save, 'undo')).ok, true)
    assert.equal(f.versions.has('v2'), false)
    const history = f.add(mode, 'auto', null, f.first.payload)
    await f.reload()
    for (const id of ['library.rename', 'library.delete'])
      assert.equal(
        (
          await f.run(id, {
            versionId: history.id,
            ...(id === 'library.rename' ? { name: 'X' } : {}),
          })
        ).reason,
        'protected'
      )
    const copy = await f.plan('library.copy', { versionId: history.id, name: 'Clone' })
    assert.equal((await f.confirm(copy)).ok, true)
    assert.equal(f.versions.get('v4').payload, history.payload)
    const rename = await f.plan('library.rename', { versionId: 'v1', name: 'Focus' })
    assert.equal((await f.confirm(rename)).ok, true)
    assert.equal(f.first.name, 'Focus')
    assert.equal((await f.confirm(rename, 'undo')).ok, true)
    assert.equal(f.first.name, 'Work')
    await f.reload()
    const del = await f.plan('library.delete', { versionId: 'v1' })
    assert.equal(del.confirmations[0].risk, 'L4')
    assert.equal((await f.confirm(del)).ok, true)
    assert.equal(f.versions.has('v1'), false)
    assert.equal(f.versions.has(history.id), true)
    assert.deepEqual(f.db, before)
  })

for (const mode of ['paged', 'scroll'])
  test(`LIB-01 ${mode}: library.compare, library.preview, library.apply are mode isolated`, async t => {
    const f = await fixture(t, mode)
    const other = mode === 'paged' ? SCROLL_LAYOUT_KEY : LAYOUT_KEY
    const before = f.db.get(other)
    const args = { versionId: 'v1' }
    assert.equal((await f.run('library.compare', args)).value.moved, 2)
    assert.equal((await f.run('library.preview', args)).value.impact.moved, 2)
    const p = await f.plan('library.apply', args)
    assert.deepEqual(f.writes, [])
    const preview = await f.plans.preview(p)
    assert.equal(preview.value.mode, mode)
    assert.equal((await f.confirm(p)).ok, true)
    assert.equal(f.db.get(other), before)
    assert.equal(
      JSON.parse(f.db.get(mode === 'paged' ? LAYOUT_KEY : SCROLL_LAYOUT_KEY)).items[0].key,
      'b'
    )
    assert.equal((await f.confirm(p, 'undo')).ok, true)
  })

test('AI-01 context and lifecycle conflicts do not leak payloads or bypass protected objects', async t => {
  const f = await fixture(t)
  const ctx = libraryContext('paged', f.first)
  assert.deepEqual(ctx, {
    source: 'library',
    layoutMode: 'paged',
    containerId: 'library:paged',
    selectedIds: ['v1'],
    versionRevision: 0,
  })
  Object.assign(f.context, ctx, { locked: true })
  f.add('paged', 'saved', 'Work', f.first.payload)
  await f.reload()
  assert.deepEqual(
    (await f.run('library.list')).value.versions.map(v => v.id),
    ['v1']
  )
  assert.equal((await f.run('library.preview', { versionId: 'v2' })).reason, 'protected')
  assert.equal(libraryCoverage.length, 8)
  assert.doesNotMatch(JSON.stringify(await f.run('library.list')), /payload|slots|thumbnail/)
  assert.equal(
    (await f.run('library.rename', { versionId: 'v1', name: 'C:/private' })).reason,
    'invalid'
  )
  assert.equal(
    (await f.run('library.delete', { versionId: 'v1', confirmed: true })).reason,
    'invalid'
  )
  f.context.scope.protectedIds.push('a')
  assert.equal((await f.run('library.apply', { versionId: 'v1' })).reason, 'protected')
  f.context.scope.protectedIds = []
  const p = await f.plan('library.rename', { versionId: 'v1', name: 'New' })
  f.first.revision++
  assert.equal((await f.confirm(p)).reason, 'conflict')
  assert.deepEqual(f.writes, [])
  await assert.rejects(readVersion('scroll', f.first))
  f.fail.save_layout_version = true
  await assert.rejects(saveNamed('paged', 'Example'))
  assert.equal(f.versions.size, 2)
  await f.reload()
  assert.equal((await f.run('library.list')).reason, 'conflict')
})

test('LIB-01 revoked approvals, native failures and later edits never report successful application or overwrite changes', async t => {
  const f = await fixture(t, 'scroll')
  const p = await f.plan('library.rename', { versionId: 'v1', name: 'Review' })
  f.authority.consume = () => ({ ok: false, reason: 'denied' })
  assert.equal((await f.confirm(p)).reason, 'denied')
  assert.equal(f.first.name, 'Work')
  f.authority.consume = () => success(null)
  const copy = await f.plan('library.copy', { versionId: 'v1', name: 'Copy' })
  f.fail.save_layout_version = true
  assert.equal((await f.confirm(copy)).ok, false)
  assert.equal(f.versions.size, 1)
  f.fail.save_layout_version = false
  const rename = await f.plan('library.rename', { versionId: 'v1', name: 'Review' })
  assert.equal((await f.confirm(rename)).ok, true)
  f.first.revision++
  f.first.name = 'Later'
  assert.equal((await f.confirm(rename, 'undo')).ok, false)
  assert.equal(f.first.name, 'Later')
})

test('LIB-01 missing icon collapse, additions, capacity migration, no history and independent auto snapshots', async t => {
  const f = await fixture(t)
  const old = layout('scroll', ['a', 'gone'])
  const current = layout('scroll')
  const { draft, missing, retained } = adaptVersion(old, ['a', 'b'])
  assert.deepEqual(missing, ['gone'])
  assert.deepEqual(retained, ['b'])
  assert.deepEqual(draft.scrollGroups[0].itemIds, ['a'])
  old.columns = 1
  assert.equal(compareLayouts(old, current).reflow, true)
  assert.match(impactText(old, current, current), /缺失跳过 1.*新增保留 1/)
  setLayoutHistoryPaused(false)
  for (const mode of ['scroll', 'paged'])
    recordAutoLayoutSnapshot(JSON.stringify(layout(mode)), mode)
  await flushBackupHistory()
  assert.deepEqual(
    [...f.versions.values()]
      .filter(v => v.kind === 'auto')
      .map(v => v.scope)
      .sort(),
    ['paged', 'scroll']
  )
})
