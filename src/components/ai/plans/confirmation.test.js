import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { invoke } from '@tauri-apps/api/core'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { organize } from '../organizeService.ts'
import { createPlanCoordinator } from './index.ts'
import { executeLayout } from './legacy.ts'
import { readLayoutStrict, writePersistedLayout } from '../../icon-grid/services/layoutStore.ts'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'

function pending() {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
async function setup(t) {
  const db = new Map(),
    calls = []
  const icons = ['one', 'two', 'three'].map(id => ({
    id,
    name: id,
    item_type: 'app',
    path: `C:\\Synthetic\\${id}`,
    target_path: `C:\\Synthetic\\${id}.exe`,
  }))
  const site = {
    id: 'test-site',
    name: 'Example',
    item_type: 'website',
    path: 'test.url',
    target_path: 'https://example.org/',
  }
  const session = { launchpadGridViewMode: 'paged', icons, customNames: {} }
  const prompts = []
  let active,
    dialog,
    created = false
  globalThis.window = {
    crypto: globalThis.crypto,
    confirm: message => invoke('plugin:dialog|confirm', { message }),
  }
  setLayoutHistoryPaused(true)
  t.after(() => {
    clearMocks()
    delete globalThis.window
    setLayoutHistoryPaused(false)
  })
  const memory = { revision: 0, entries: [] }
  mockIPC(async (command, args) => {
    if (command === 'ai_memory' && args.action === 'policy') return structuredClone(memory)
    if (command === 'plugin:dialog|confirm') {
      prompts.push(args.message)
      dialog.opened.resolve()
      return dialog.answer.promise
    }
    if (command === 'get_layout_payload') return db.get(args.key) ?? null
    if (command === 'get_icons')
      return args.managedVersions.purpose === 'baseline'
        ? { changed: [], managed_versions: { '': (created ? 'b' : 'a').repeat(64) } }
        : {
            changed: [{ id: site.id, target_path: site.target_path }],
            managed_versions: { [site.id]: 'c'.repeat(64) },
          }
    calls.push(command)
    if (command === 'set_layout_payload') {
      assert.equal(args.expectedRevision, JSON.parse(db.get(args.key) ?? '{}').revision ?? 0)
      return void db.set(args.key, args.payload)
    }
    if (command === 'create_icon_entry') {
      created = true
      return {
        imported_count: 1,
        duplicate_count: 0,
        managed_id: site.id,
        managed_library: 'b'.repeat(64),
        managed_version: 'c'.repeat(64),
      }
    }
    throw new Error(command)
  })
  const env = {
    current: () => session,
    showPreview: value => {
      active = value
    },
    currentPreview: id => {
      assert.equal(id, 'active')
      return active
    },
    refresh: () => {},
    defaultScrollGroupName: () => '',
  }
  const run = (action, input = {}) => organize({ action, input }, env)
  const show = async action => {
    dialog = { opened: pending(), answer: pending() }
    const result = action()
    await dialog.opened.promise
    return { result, ...dialog.answer }
  }
  await writePersistedLayout(
    {
      items: icons.map(({ id: key }) => ({ type: 'icon', key })),
      slots: ['one', 'two', 'three', null],
      dockKeys: [],
      pageSize: 4,
      columns: 2,
      geometryKey: `fixture-${crypto.randomUUID()}`,
    },
    'paged',
    0,
    false
  )
  const { version } = await run('list')
  const groups = [{ folder_name: 'Editors', icon_keys: ['one', 'two'] }]
  const { planId } = await run('preview', { groups, version })
  const website = async () =>
    run('showPreview', {
      version,
      groups: [],
      websites: [{ url: site.target_path, display_name: 'Example', placement: 'grid' }],
    })
  const commit = () => run('commit', { version, previewId: 'active' })
  const apply = () => run('apply', { planId })
  const undo = () => run('restore', { planId })
  calls.length = 0
  return {
    run,
    memory,
    show,
    apply,
    undo,
    commit,
    website,
    session,
    calls,
    prompts,
    db,
    version,
    groups,
    planId,
    active: () => active,
  }
}

test('CLI revocation invalidates an open approval and never exposes a layout in results', async t => {
  const { run, show, apply, planId } = await setup(t)
  const before = await readLayoutStrict('paged')
  const prompt = await show(apply)
  const pending = await run('result', { planId })
  assert.equal(pending.state, 'preview')
  assert.equal(pending.recoverable, false)
  assert.equal('approvals' in pending, false)
  assert.ok(pending.expiresAt > Date.now())
  assert.doesNotMatch(JSON.stringify(pending), /Editors|draft|context|callId/)
  assert.equal((await run('revoke', { planId })).revoked, true)
  prompt.resolve(true)
  await assert.rejects(prompt.result)
  assert.equal((await run('result', { planId })).state, 'cancelled')
  await assert.rejects(apply())
  await assert.rejects(run('result', { planId: crypto.randomUUID() }), /missing/)
  assert.deepEqual(await readLayoutStrict('paged'), before)
})

for (const topic of ['folders', 'layout']) {
  for (const restoring of [false, true]) {
    test(`CLI ${restoring ? 'undo' : 'submit'} rejects ${topic} protection during review`, async t => {
      const { memory, apply, undo, show } = await setup(t)
      if (restoring) {
        const accepted = await show(apply)
        accepted.resolve(true)
        await accepted.result
      }
      const before = await readLayoutStrict('paged')
      const pending = await show(restoring ? undo : apply)
      memory.entries = [{ topic, choice: 'protect', paused: false }]
      memory.revision++
      pending.resolve(true)
      await assert.rejects(pending.result, /conflict/)
      assert.deepEqual(await readLayoutStrict('paged'), before)
    })
  }
}

test('CLI list and get expose neither private entries nor targets', async t => {
  const { session, run } = await setup(t)
  session.icons.push({ id: 'web', name: 'Example', item_type: 'website', path:'https://example.org/?tab=demo.url', target_path: 'https://example.org/?tab=demo' }, {id:'private', name:'secret', item_type:'app', path:'C:\\Synthetic\\secret', target_path:'C:\\Synthetic\\secret.exe', hidden:true})
  for (const action of ['list','get']) {
    const response = await run(action)
    assert.doesNotMatch(JSON.stringify(response), /private|secret|tab=demo|target_leaf/)
    assert.equal(response.icons.length, 4)
  }
})

test('Tauri confirm capability only grants confirmation to trusted windows', () => {
  const config = JSON.parse(
    readFileSync(
      new URL('../../../../src-tauri/capabilities/confirmed-actions.json', import.meta.url),
      'utf8'
    )
  )
  assert.deepEqual(config.windows, ['main', 'ai', 'settings'])
  assert.deepEqual(config.permissions, ['dialog:allow-confirm'])
  assert.equal(config.remote, undefined)
})

test('async CLI approval: pending has no journal lock; false, rejected and truthy non-booleans cannot approve; concurrent yes commits once', async t => {
  const { show, apply, undo, calls, run, version, groups, prompts, planId } = await setup(t)
  const before = await readLayoutStrict('paged')
  for (const answer of [false, 'yes', 1, null, new Error('no permission')]) {
    const prompt = await show(apply)
    assert.deepEqual(calls, [])
    if (answer instanceof Error) prompt.reject(answer)
    else prompt.resolve(answer)
    await assert.rejects(prompt.result, /取消/)
    assert.deepEqual(calls, [])
  }
  const first = await show(apply)
  const second = await show(apply)
  // A distinct CLI preview performs a real journal transaction while the native dialog is open.
  assert.ok((await run('preview', { version, groups })).planId)
  assert.deepEqual(await readLayoutStrict('paged'), before)
  first.resolve(true)
  assert.equal((await first.result).ok, true)
  const after = await readLayoutStrict('paged')
  assert.equal(after.revision, before.revision + 1)
  const count = calls.length
  const applied = await run('result', { planId })
  assert.equal(applied.state, 'applied')
  assert.equal(applied.recoverable, true)
  assert.equal('approvals' in applied, false)
  await assert.rejects(run('revoke', { planId }), /conflict/)
  second.resolve(true)
  await assert.rejects(second.result, /变更/)
  const shown = prompts.length
  assert.equal((await apply()).ok, true)
  assert.equal(prompts.length, shown)
  assert.equal(calls.length, count)
  const cancel = await show(undo)
  assert.equal(calls.length, count)
  cancel.resolve(false)
  await assert.rejects(cancel.result, /取消/)
  assert.equal(calls.length, count)
  const accepted = await show(undo)
  accepted.resolve(true)
  await accepted.result
  const restored = await run('result', { planId })
  assert.equal(restored.state, 'undone')
  assert.equal(restored.recoverable, false)
  assert.equal('approvals' in restored, false)
  assert.deepEqual((await readLayoutStrict('paged')).slots, before.slots)
  await assert.rejects(undo(), /expired/)
})

test('async approval revalidates the caller, original immutable draft and deadline before touching the journal', async t => {
  const { show, apply, session, db, calls } = await setup(t)
  const now = Date.now
  t.after(() => {
    Date.now = now
  })
  const late = await show(apply)
  Date.now = () => now() + 100000
  late.resolve(true)
  await assert.rejects(late.result, /取消/)
  Date.now = now
  const object = await show(apply)
  const old = session.icons[0].target_path
  session.icons[0].target_path = 'D:\\Other\\one.exe'
  object.resolve(true)
  await assert.rejects(object.result, /变更/)
  session.icons[0].target_path = old
  const key = [...db.keys()].find(name => name.endsWith('plans.v1')),
    original = db.get(key)
  for (const mutate of [
    row => {
      row.preview.draft.items[0].name = 'other'
    },
    row => {
      row.plan.context.callerId = 'other'
    },
    row => {
      row.plan.diffs[0].after = 'other'
    },
    row => {
      row.plan.revision++
    },
  ]) {
    const prompt = await show(apply),
      journal = JSON.parse(original)
    mutate(journal.records[0])
    journal.revision++
    db.set(key, JSON.stringify(journal))
    prompt.resolve(true)
    await assert.rejects(prompt.result)
    db.set(key, original)
  }
  const expired = JSON.parse(original)
  expired.records[0].updatedAt = now() - 899000
  db.set(key, JSON.stringify(expired))
  const prompt = await show(apply)
  Date.now = () => now() + 2000
  prompt.resolve(true)
  await assert.rejects(prompt.result, /取消|expired/)
  assert.deepEqual(calls, [])
})

test('chat undo waits for explicit true and rejects a late changed layout; no writes on dialog error', async t => {
  const { run, show, version, groups, commit, calls } = await setup(t)
  await run('showPreview', { version, groups })
  const { planRef } = await commit()
  const undo = () => executeLayout(planRef, 'chat', true, () => run('snapshot'))
  calls.length = 0
  const rejected = await show(undo)
  rejected.reject(new Error('denied'))
  await assert.rejects(rejected.result, /取消/)
  assert.deepEqual(calls, [])
  const changed = await show(undo)
  const live = await readLayoutStrict('paged')
  await writePersistedLayout(
    { ...live, items: live.items.map(i => (i.type === 'folder' ? { ...i, name: 'Changed' } : i)) },
    'paged',
    live.revision,
    false
  )
  changed.resolve(true)
  await assert.rejects(changed.result, /变更/)
  assert.equal(calls.length, 1)
  assert.equal((await readLayoutStrict('paged')).items[0].name, 'Changed')
  const stored = await createPlanCoordinator({}).get(planRef)
  assert.equal(stored.value.state, 'applied')
})

test('website L3 approval checks original preview, scope, baseline and duplicate request before any extraction or creation', async t => {
  const { show, commit, website, calls, session, active } = await setup(t)
  await website()
  for (const answer of [false, new Error('dialog unavailable')]) {
    const prompt = await show(commit)
    if (answer === false) prompt.resolve(false)
    else prompt.reject(answer)
    await assert.rejects(prompt.result, /取消/)
  }
  const stale = await show(commit)
  active().previewRevision = 1
  stale.resolve(true)
  await assert.rejects(stale.result, /变更/)
  const changed = await show(commit)
  session.customNames[session.icons[0].path] = 'Changed'
  changed.resolve(true)
  await assert.rejects(changed.result, /变更/)
  session.customNames = {}
  const other = await show(commit)
  active().sessionId = 'other'
  other.resolve(true)
  await assert.rejects(other.result, /变更/)
  const approved = await show(commit)
  await assert.rejects(commit(), /取消/)
  assert.deepEqual(calls, [])
  approved.resolve(true)
  assert.equal((await approved.result).ok, true)
  assert.equal(calls.filter(c => c === 'create_icon_entry').length, 1)
  assert.equal(calls.filter(c => c === 'extract_website_icon').length, 0)
  await assert.rejects(commit(), /变更/)
})
