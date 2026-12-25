import test from 'node:test'
import assert from 'node:assert/strict'
import { createPlanCoordinator } from '../../plans/index.ts'
import { createCapabilityRegistry, success, refuse } from '../../contracts/index.ts'
import { createEntryManager } from './manager.ts'
import { entryInfo, entryKinds, libraryTarget } from './catalog.ts'
import { runEntryBatch, createEntryConfirmation } from './review.ts'

function setup() {
  const state = {
    now: 5,
    approve: true,
    grant: true,
    writes: 0,
    reviews: [],
    calls: 0,
    icons: [
      {
        id: 'a',
        name: 'Alpha',
        item_type: 'executable',
        target_path: 'C:\\Private\\a.exe',
        launch_arguments: 'private-value',
      },
      { id: 'b', name: 'Web', item_type: 'website', target_path: 'https://example.org/' },
    ],
  }
  const scope = {
    allowedIds: ['a', 'b', libraryTarget],
    protectedIds: [],
    operations: [
      'layout.crossMode',
      ...entryKinds.flatMap(k => [entryInfo(k).id, entryInfo(k, true).id]),
    ],
  }
  const context = {
    callerId: 'local',
    source: 'chat',
    taskId: 't',
    sessionId: 's',
    authorizationVersion: 1,
    layoutMode: 'scroll',
    containerId: null,
    locked: false,
    mode: 'collaborate',
    selectedIds: [],
    scope,
    baseline: 'base',
  }
  const req = { context, callId: 'c', signal: new AbortController().signal, confirmation: null }
  const authority = {
    now: () => state.now,
    current: () =>
      state.grant
        ? success({ callerId: 'local', scope, expiresAt: 10000000, version: 1 })
        : refuse('denied'),
    consume: () => (state.approve ? success(null) : refuse('denied')),
  }
  const registry = createCapabilityRegistry(authority)
  const receipts = new Map()
  let counter = 1
  const next = () => String(counter++).padStart(64, '0')
  const versions = { '': next(), a: next(), b: next() }
  function change(id) {
    versions[''] = next()
    versions[id] = next()
  }
  const service = {
    async read() {
      return structuredClone({ changed: state.icons, managed_versions: versions })
    },
    async draft(i) {
      return {
        displayName: i.name,
        targetPath: i.target_path,
        workingDirectory: i.working_directory ?? '',
        launchArguments: i.launch_arguments ?? '',
        customIconPath: '',
        iconSource: 'target',
      }
    },
    async pick(folder, artwork) {
      if (artwork) return ['C:\\Private\\art.png']
      return folder
        ? ['C:\\Private']
        : ['C:\\Private\\a.lnk', 'C:\\Private\\b.lnk', 'C:\\Private\\c.lnk']
    },
    render: v => 'data:image/png;base64,' + v,
    async receipt(key, data) {
      if (data === null) receipts.delete(key)
      else if (data) receipts.set(key, structuredClone(data))
      else return structuredClone(receipts.get(key))
    },
    async update(id, d, v) {
      if (v !== versions[id]) throw 'entry-conflict'
      state.writes++
      Object.assign(
        state.icons.find(i => i.id === id),
        {
          name: d.displayName,
          target_path: d.targetPath,
          launch_arguments: d.launchArguments,
          working_directory: d.workingDirectory,
          icon_text: d.iconText,
          custom_icon_path: d.customIconPath,
        }
      )
      change(id)
      return versions[id]
    },
    async create(d, v) {
      assert.equal(v, versions[''])
      if (d.displayName === 'b.lnk') return { duplicate_count: 1 }
      state.writes++
      const id = 'new' + counter
      state.icons.push({ id, name: d.displayName, target_path: d.targetPath })
      change(id)
      return { managed_id: id, managed_version: versions[id] }
    },
    async remove(id, v) {
      assert.equal(v, versions[id])
      state.writes++
      state.icons = state.icons.filter(i => i.id !== id)
      delete versions[id]
      versions[''] = next()
      return 1
    },
  }
  let journal = { version: 1, revision: 0, records: [] }
  const storage = {
    read: async () => structuredClone(journal),
    write: async (j, rev) => {
      assert.equal(rev, journal.revision)
      journal = structuredClone(j)
      return true
    },
  }
  let plans, manager
  const host = {
    authority,
    async stage(diff) {
      return plans.create(context, { changes: [diff] })
    },
    async confirm(r) {
      state.reviews.push(r)
      state.onConfirm?.()
      return state.approveUI !== false
    },
    changed() {},
  }
  let unregister
  function restart() {
    unregister?.()
    manager = createEntryManager(host, service)
    unregister = manager.register(registry)
    plans = createPlanCoordinator(
      { authority, resolve: manager.resolve, actions: manager.actions },
      { storage }
    )
  }
  restart()
  const preview = (k, args) =>
    registry.execute({ id: entryInfo(k, true).id, version: 1, args }, req)
  async function commit(ref, direction = 'submit') {
    const plan = await plans.get(ref)
    assert.ok(plan.ok, JSON.stringify(plan))
    return plans.confirm(ref, req, plan.value.confirmations, direction)
  }
  async function run(k, args) {
    const result = await preview(k, args)
    return result.ok ? commit(result.value) : result
  }
  return {
    state,
    context,
    req,
    manager,
    preview,
    run,
    commit,
    change,
    restart,
    scope,
    registry,
    plans,
    journal: () => JSON.stringify(journal),
  }
}

test('entries.import: separate W02 approvals, duplicate in middle, no private path in plan, restart undo', async () => {
  const h = setup(),
    files = await h.manager.pick(h.context)
  h.scope.allowedIds.push(...files.map(f => f.handle))
  const results = await runEntryBatch(
    files.map(({ handle, targetId }) => ({
      id: 'entry.import.preview',
      version: 1,
      args: { handle, targetId },
    })),
    call => h.run('import', call.args),
    h.req.signal
  )
  assert.deepEqual(
    results.map(r => (r.ok ? true : r.reason)),
    [true, 'conflict', true]
  )
  assert.equal(h.state.writes, 2)
  assert.equal(h.state.reviews.length, 3)
  assert.doesNotMatch(h.journal(), /Private|\.lnk|private-value/)
  h.restart()
  assert.ok((await h.commit(results[0].value, 'undo')).ok)
  assert.equal(h.state.icons.at(-1).name, 'c.lnk')
})
test('entries.artwork: the picker binds an image to one target; no arbitrary path input', async () => {
  const h = setup()
  const [{ handle, targetId }] = await h.manager.pick(h.context, 'a', true)
  assert.equal((await h.preview('artwork', { handle, targetId: 'b' })).reason, 'denied')
  assert.ok((await h.run('artwork', { handle, targetId })).ok)
  assert.equal(h.state.icons[0].custom_icon_path, 'C:\\Private\\art.png')
  assert.equal((await h.preview('artwork', { handle, targetId })).reason, 'denied')
  assert.doesNotMatch(h.journal(), /art\.png/)
})
test('entries.rename and entries.icon: idempotent, object-scoped undo preserves unrelated edits', async () => {
  const h = setup()
  const first = await h.run('rename', { targetId: 'a', value: 'A2' })
  assert.ok(first.ok, JSON.stringify(first))
  assert.equal(h.state.icons[0].name, 'A2')
  await h.commit(first.value)
  assert.equal(h.state.writes, 1)
  h.change('b')
  h.restart()
  assert.ok((await h.commit(first.value, 'undo')).ok)
  assert.equal(h.state.icons[0].name, 'Alpha')
  const icon = await h.run('icon', { targetId: 'a', value: '文' })
  assert.ok(icon.ok)
  h.change('a')
  assert.equal((await h.commit(icon.value, 'undo')).reason, 'conflict')
})
test('entries.websiteAdd, entries.websiteEdit, entries.remove use the same visible library and reject dangerous destinations', async () => {
  const h = setup()
  for (const url of [
    'file:///C:/App',
    'javascript:alert(1)',
    'https://user:pw@example.com',
    'C:\\Private',
  ])
    assert.equal((await h.preview('websiteEdit', { targetId: 'b', url })).reason, 'invalid')
  assert.ok(
    (
      await h.run('websiteAdd', {
        targetId: libraryTarget,
        url: 'https://example.net',
        value: 'Docs',
      })
    ).ok
  )
  assert.ok((await h.run('websiteEdit', { targetId: 'b', url: 'https://example.com' })).ok)
  assert.equal(h.state.icons[1].target_path, 'https://example.com/')
  assert.equal(
    (await h.preview('remove', { targetId: 'b', preserveSourceFiles: false })).reason,
    'invalid'
  )
  assert.ok((await h.run('remove', { targetId: 'b' })).ok)
  assert.equal(
    h.state.icons.some(i => i.id === 'b'),
    false
  )
  assert.doesNotMatch(h.journal(), /example\./)
})
test('entries.arguments and entries.directory: local input only, fresh trusted approval, revocation at write', async () => {
  const h = setup()
  assert.equal((await h.preview('arguments', { targetId: 'a', value: '--run' })).reason, 'invalid')
  assert.equal(
    (await h.preview('directory', { targetId: 'a', handle: 'C:\\other' })).reason,
    'denied'
  )
  const issue = () => h.manager.launchInput(h.context, 'a', '--private-test')
  h.state.approveUI = false
  assert.equal((await h.run('arguments', issue())).reason, 'cancelled')
  assert.equal(h.state.writes, 0)
  h.state.approveUI = true
  assert.ok((await h.run('arguments', issue())).ok)
  const [{ handle, targetId }] = await h.manager.pick(h.context, 'a')
  assert.ok((await h.run('directory', { targetId, handle })).ok)
  assert.equal(h.state.icons[0].working_directory, 'C:\\Private')
  assert.doesNotMatch(h.journal(), /private/i)
  h.state.onConfirm = () => (h.state.grant = false)
  assert.equal((await h.run('remove', { targetId: 'a' })).reason, 'denied')
  assert.equal(h.state.writes, 2)
})
test('stale versions, caller substitution, missing grants and protected or expired requests never write', async () => {
  const h = setup(),
    args = { targetId: 'a', value: 'Renamed' }
  const first = await h.preview('rename', args)
  h.change('a')
  assert.equal((await h.commit(first.value)).reason, 'conflict')
  const second = await h.preview('rename', args)
  h.state.now += 600001
  assert.equal((await h.commit(second.value)).reason, 'expired')
  h.state.approve = false
  assert.equal((await h.run('rename', args)).reason, 'denied')
  h.state.approve = true
  const input = h.manager.launchInput(h.context, 'a', 'x')
  h.context.taskId = 'other'
  assert.equal((await h.preview('arguments', input)).reason, 'denied')
  h.scope.protectedIds.push('a')
  assert.equal((await h.preview('rename', args)).reason, 'protected')
  h.scope.protectedIds.pop()
  h.state.onConfirm = () => h.change('a')
  assert.equal((await h.run('rename', args)).reason, 'conflict')
  for (const id of ['entry.deleteSource', 'entry.moveSource', 'entry.remove', 'entry.execute'])
    assert.equal(
      (await h.registry.execute({ id, version: 1, args: {} }, h.req)).reason,
      'unavailable'
    )
  assert.equal(h.state.writes, 0)
})
test('partial stops batch, detached confirmation refuses synthetic clicks and cancels on close', async () => {
  const controller = createEntryConfirmation(),
    stop = controller.subscribe(() => {}),
    signal = new AbortController().signal
  const review = { kind: 'remove' },
    approval = controller.confirm(review, signal)
  controller.decide(review, true, new Event('click'))
  assert.equal(controller.read(), review)
  stop()
  assert.equal(await approval, false)
  let calls = 0
  const result = await runEntryBatch(
    [{}, {}],
    async () => {
      calls++
      throw Error('offline')
    },
    signal
  )
  assert.equal(calls, 1)
  assert.deepEqual(
    result.map(r => r.reason),
    ['partial', 'cancelled']
  )
})
