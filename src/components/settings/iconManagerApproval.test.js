import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { hiddenIcons } from '../../lib/hiddenIcons.ts'
import { setLayoutHistoryPaused } from '../layout-library/layoutLibrary.ts'
import {
  calculateLayoutChecksum,
  LAYOUT_KEY,
  SCROLL_LAYOUT_KEY,
} from '../icon-grid/services/layoutStore.ts'
import {
  createManagerApproval,
  checkLibrary,
  checkInvalidScan,
  loadManagerView,
  readResetBaseline,
  resetApprovedLayouts,
} from './iconManagerApproval.ts'

import { commitDeletion, readDeletion } from './managerDeletion.ts'
const tick = () => new Promise(resolve => setImmediate(resolve))
const targets = [{ id: 'a' }]
const row = {
  id: 'a',
  name: 'Private name',
  hidden: true,
  path: 'not-for-prompt',
  target_path: 'app',
  item_type: 'file',
  origin: 'new',
}
const invalid = {
  id: 'a',
  name: 'A',
  path: 'fixture',
  target_path: 'missing',
  reason: 'target_missing',
  hidden: false,
}
function payload(revision, key = 'a') {
  const layout = { items: [{ type: 'icon', key }], slots: [key], dockKeys: [], revision }
  return JSON.stringify({ version: 10, ...layout, checksum: calculateLayoutChecksum(layout) })
}
function setup(t) {
  const prompt = Promise.withResolvers()
  const state = {
    now: 0,
    visible: true,
    focused: true,
    version: 'a'.repeat(64),
    asked: [],
    writes: [],
    invalid: [invalid],
    private: [row],
    layouts: new Map([
      [LAYOUT_KEY, payload(3)],
      [SCROLL_LAYOUT_KEY, payload(6)],
    ]),
  }
  globalThis.window = {}
  setLayoutHistoryPaused(true)
  mockIPC(async (cmd, args) => {
    switch (cmd) {
      case 'hidden_password_configured':
        return true
      case 'unlock_hidden_icons':
        return 'fixture-grant'
      case 'lock_hidden_icons':
        return
      case 'get_icons':
        if (args.manualSnapshot) {
          assert.equal(args.iconSize, 64)
          assert.equal(!!args.access, args.manualSnapshot.hidden)
          state.before = structuredClone(args)
          return { managed_versions: { '': state.stamp ?? state.version } }
        }
        assert.deepEqual(args.managedVersions, { purpose: 'baseline' })
        return { managed_versions: { '': state.version } }
      case 'get_icon_manager_items':
        if (args.access && state.revoked) throw Error('hidden_icons_locked')
        return structuredClone(args.access ? state.private : [invalid])
      case 'scan_invalid_icons':
        return structuredClone(state.invalid)
      case 'get_layout_payload':
        return state.layouts.get(args.key) ?? null
      case 'set_layout_payloads':
        state.writes.push(args)
        return
      case 'delete_icons':
        state.writes.push(args)
        assert.deepEqual(args.manualBatch, state.before.manualSnapshot)
        assert.equal(args.access, state.before.access)
        assert.equal(args.expectedBatch, state.stamp ?? state.version)
        assert.deepEqual(
          args.targets,
          args.manualBatch.items.map(({ id }) => ({ id }))
        )
        return state.count ?? args.targets.length
      default:
        throw Error(`Unexpected IPC: ${cmd}`)
    }
  })
  t.after(() => {
    hiddenIcons.lock()
    clearMocks()
    delete globalThis.window
    setLayoutHistoryPaused(false)
  })
  const approval = createManagerApproval({
    access: hiddenIcons,
    now: () => state.now,
    visible: () => state.visible,
    focused: async () => state.focused,
    ask: message => {
      state.asked.push(message)
      return prompt.promise
    },
  })
  const run = (
    access,
    read = () => checkLibrary(access, access ? [row] : [invalid], 'a'.repeat(64))
  ) =>
    approval.run({
      access,
      message: 'Remove 1?',
      read: async () =>
        (await read())
          ? readDeletion(
              access ? 'managerBulk' : 'invalid',
              [access ? row : invalid],
              [true, true],
              access
            )
          : null,
      commit: commitDeletion,
    })
  const reset = () =>
    approval.run({ message: 'Reset?', read: readResetBaseline, commit: resetApprovedLayouts })
  return { state, prompt, approval, run, reset }
}

test('real adapter awaits the plugin window.confirm promise before rechecking and committing', async t => {
  const { state, prompt } = setup(t)
  const saved = globalThis.document
  globalThis.document = { hidden: false }
  t.after(() => {
    if (saved) globalThis.document = saved
    else delete globalThis.document
  })
  window.confirm = () => prompt.promise
  const pending = createManagerApproval().run({
    message: 'Remove?',
    read: () => checkLibrary(undefined, [], state.version),
    commit: () => assert.fail('cancelled'),
  })
  await tick()
  assert.deepEqual(state.writes, [])
  prompt.resolve(false)
  await pending
  assert.deepEqual(state.writes, [])
})

for (const answer of [true, false, undefined, 1, 'true', 'error'])
  test(`bulk: strict asynchronous consent ${typeof answer}:${answer}`, async t => {
    const { state, prompt, run } = setup(t)
    const first = run()
    await tick()
    await run()
    assert.equal(state.asked.length, 1)
    assert.equal(state.writes.length, 0)
    if (answer === 'error') prompt.reject(new Error('not permitted'))
    else prompt.resolve(answer)
    await first
    assert.deepEqual(
      state.writes,
      answer === true
        ? [
            {
              targets,
              expectedBatch: state.version,
              manualBatch: state.before.manualSnapshot,
              preserveSourceFiles: true,
            },
          ]
        : []
    )
  })

for (const change of ['closed', 'expired', 'selection', 'refresh', 'baseline', 'during-validation'])
  test(`late consent has no effect after ${change}`, async t => {
    const { state, prompt, approval, run } = setup(t)
    let reads = 0
    const pending = run(undefined, async () => {
      const stamp = await checkLibrary(undefined, [], 'a'.repeat(64))
      if (++reads === 2 && change === 'during-validation') approval.invalidate()
      return stamp
    })
    await tick()
    if (change === 'closed') state.visible = false
    if (change === 'expired') state.now = 120001
    if (change === 'selection' || change === 'refresh') approval.invalidate()
    if (change === 'baseline') state.version = 'b'.repeat(64)
    prompt.resolve(true)
    await pending
    assert.deepEqual(state.writes, [])
  })

for (const change of [
  'modal-blur',
  'lost-focus',
  'revoked',
  'changed-row',
  'password-changed',
  'native-revoked',
])
  test(`hidden bulk: ${change}`, async t => {
    const { state, prompt, run } = setup(t)
    await hiddenIcons.request('open')
    await hiddenIcons.submit({ password: '012345' })
    const access = hiddenIcons.snapshot().access
    const view = await loadManagerView(access)
    const pending = run(access, () => checkLibrary(access, view.icons, view.version))
    await tick()
    hiddenIcons.onBlur()
    assert.deepEqual(state.asked, ['Remove 1?'])
    assert.equal(hiddenIcons.snapshot().access, access)
    if (change === 'revoked') hiddenIcons.lock()
    if (change === 'native-revoked') state.revoked = true
    if (change === 'password-changed') hiddenIcons.passwordChanged()
    if (change === 'lost-focus') state.focused = false
    if (change === 'changed-row') state.private = [{ ...row, name: 'changed' }]
    prompt.resolve(true)
    await pending
    assert.deepEqual(
      state.writes,
      change === 'modal-blur'
        ? [
            {
              targets,
              access,
              expectedBatch: state.version,
              manualBatch: state.before.manualSnapshot,
              preserveSourceFiles: true,
            },
          ]
        : []
    )
    if (change === 'native-revoked') assert.equal(hiddenIcons.snapshot().access, undefined)
    hiddenIcons.onBlur()
    assert.equal(hiddenIcons.snapshot().access, undefined)
    assert.equal(await hiddenIcons.mutate('delete', targets, access), null)
  })

for (const change of ['valid', 'rescanned', 'repaired', 'different-reason', 'library'])
  test(`invalid scan checks the live result: ${change}`, async t => {
    const { state, prompt, approval, run } = setup(t)
    const view = await loadManagerView()
    const pending = run(undefined, () => checkInvalidScan([invalid], view.version))
    await tick()
    assert.equal(state.writes.length, 0)
    if (change === 'rescanned') approval.invalidate()
    if (change === 'repaired') state.invalid = []
    if (change === 'different-reason') state.invalid = [{ ...invalid, reason: 'entry_missing' }]
    if (change === 'library') state.version = 'b'.repeat(64)
    prompt.resolve(true)
    await pending
    assert.equal(state.writes.length, change === 'valid' ? 1 : 0)
    if (change === 'valid') assert.equal(state.writes[0].preserveSourceFiles, true)
  })

for (const change of [
  'valid',
  'cancelled',
  'closed',
  'paged',
  'scroll',
  'same-revision',
  'invalid',
  'legacy',
  'checksum',
])
  test(`reset validates both persisted layouts: ${change}`, async t => {
    const { state, prompt, approval, reset } = setup(t)
    const pending = reset()
    await tick()
    assert.deepEqual(state.asked, ['Reset?'])
    assert.deepEqual(state.writes, [])
    if (change === 'closed') approval.invalidate()
    if (change === 'paged') state.layouts.set(LAYOUT_KEY, payload(4))
    if (change === 'scroll') state.layouts.set(SCROLL_LAYOUT_KEY, payload(7))
    if (change === 'same-revision') state.layouts.set(LAYOUT_KEY, payload(3, 'other'))
    if (change === 'invalid') state.layouts.set(SCROLL_LAYOUT_KEY, 'broken')
    if (change === 'legacy')
      state.layouts.set(
        SCROLL_LAYOUT_KEY,
        JSON.stringify({ version: 9, items: [], slots: [], dockKeys: [] })
      )
    if (change === 'checksum')
      state.layouts.set(
        SCROLL_LAYOUT_KEY,
        JSON.stringify({ ...JSON.parse(payload(6)), checksum: '00000000' })
      )
    prompt.resolve(change !== 'cancelled')
    await pending
    if (change !== 'valid') return assert.deepEqual(state.writes, [])
    assert.equal(state.writes.length, 1)
    const { entries } = state.writes[0]
    assert.equal(entries.action, 'resetLayouts')
    for (const [scope, revision] of [
      ['paged', 3],
      ['scroll', 6],
    ]) {
      const { expected, payload: next } = entries[scope]
      assert.equal(expected.state, 'present')
      assert.equal(expected.raw, payload(revision))
      assert.equal(
        expected.integrity,
        JSON.stringify({
          version: 10,
          items: [{ type: 'icon', key: 'a' }],
          slots: ['a'],
          dockKeys: [],
        })
      )
      assert.equal(
        next,
        JSON.stringify({
          version: 10,
          items: [],
          slots: [],
          dockKeys: [],
          placements: [],
          revision: revision + 1,
          checksum: '04141cfe',
        })
      )
    }
  })

test('source preference requires the explicit single-entry confirmation, not a bulk request', async t => {
  const { state, prompt, approval } = setup(t)
  const visible = { ...row, hidden: false }
  const read = () => readDeletion('managerSingle', [visible], [false, true])
  const pending = approval.run({ read, message: 'Recycle?', commit: commitDeletion })
  await tick()
  assert.deepEqual(state.writes, [])
  prompt.resolve(true)
  await pending
  assert.equal(state.writes[0].preserveSourceFiles, false)
  assert.equal(
    (await readDeletion('managerBulk', [visible], [true, true])).manualBatch.items[0]
      .preserveSourceFiles,
    true
  )
  for (const item_type of ['website', 'special'])
    assert.equal(
      (await readDeletion('managerSingle', [{ ...visible, item_type }], [true, true])).manualBatch
        .items[0].preserveSourceFiles,
      true
    )
  state.count = 0
  await assert.rejects(commitDeletion(await read()), /conflict/)
  assert.equal(state.writes.length, 2)
})
for (const stamp of ['', 'A'.repeat(64), 'b'.repeat(64)])
  test(`no fallback on missing or stale stamp: ${stamp}`, async t => {
    const { state, prompt, run } = setup(t)
    const pending = run()
    await tick()
    state.stamp = stamp
    prompt.resolve(true)
    await pending
    assert.deepEqual(state.writes, [])
  })
