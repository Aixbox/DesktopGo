import test from 'node:test'
import assert from 'node:assert/strict'
import { F2 } from '../contracts/tests/fixtures'
import { planSettings, settingDefaults } from '../settings/index'
import { createSettingsEffects, observeSettings, shortcuts } from './index'

const version = { baseline: 'b5', revision: 1 }
const initial = { ...settingDefaults, launchpadShortcut: 'Ctrl+Space', searchShortcut: 'Alt+Space' }
const swap = { launchpadShortcut: 'Alt+Space', searchShortcut: 'Ctrl+Space' }
const approval = d => ({
  planId: 'plan',
  revision: 5,
  risk: d.risk,
  targetIds: [d.key],
  diffIds: [d.id],
})
function harness(target, saved = {}, effective = {}) {
  const snapshot = {
    ...version,
    saved: { ...initial, ...saved },
    effective: { ...initial, ...saved, ...effective },
  }
  const plan = planSettings(
    snapshot,
    Object.entries(target).map(([key, value]) => ({ op: 'set', key, value }))
  )
  assert.equal(plan.ok, true, JSON.stringify(plan))
  const diffs = plan.value.draft.diffs
  const state = Object.fromEntries(
    Object.keys(initial).map(k => [
      k,
      { saved: snapshot.saved[k], effective: snapshot.effective[k] },
    ])
  )
  const writes = []
  const port = {
    async read(keys) {
      return structuredClone(Object.fromEntries(keys.map(k => [k, state[k]])))
    },
    async write(changes, guard, restoring) {
      guard()
      writes.push({ changes, restoring })
      for (const c of changes) state[c.key] = structuredClone(c.after)
    },
  }
  const authority = { current: d => ({ ok: true, value: approval(d) }) }
  const request = {
    context: {
      mode: 'collaborate',
      source: 'chat',
      scope: { allowedIds: Object.keys(initial), protectedIds: [], operations: ['settings.apply'] },
    },
    signal: new AbortController().signal,
    confirmation: approval(diffs[0]),
  }
  const bind = (receipts = []) => createSettingsEffects(port, authority, diffs, receipts)
  const service = bind()
  return {
    state,
    writes,
    port,
    diffs,
    authority,
    request,
    service,
    bind,
    apply: () => service.executor.apply(diffs, request),
  }
}

test('F2 P0-08: query, preview and validation do not probe by registering; conflicting peer is rejected', async () => {
  const h = harness({ launchpadShortcut: 'Shift+Space' })
  const s = await observeSettings(h.port, shortcuts, version)
  assert.equal(s.effective.searchShortcut, 'Alt+Space')
  assert.equal((await h.service.check(h.diffs[0])).ok, true)
  assert.equal((await h.service.inspect(h.diffs[0])).state, 'skipped')
  Object.assign(h.state.searchShortcut, { saved: 'Shift+Space', effective: 'Shift+Space' })
  assert.equal((await h.apply()).reason, 'conflict')
  Object.assign(h.state.launchpadShortcut, { saved: F2.shortcuts.launchpadShortcut })
  h.state.searchShortcut.effective = 'control+Space'
  h.state.searchShortcut.saved = F2.shortcuts.searchShortcut
  assert.equal((await h.service.check(h.diffs[0])).ok, true)
  assert.equal(h.writes.length, 0)
})

test('P0-08: each half of swap needs a separate consumed L3 approval; reject stale approval, protected key or revoked grant', async () => {
  const h = harness(swap)
  h.authority.current = () => ({ ok: true, value: h.request.confirmation })
  assert.equal((await h.apply()).reason, 'confirmation-required')
  h.authority.current = d => ({ ok: true, value: { ...approval(d), revision: F2.old.revision } })
  assert.equal((await h.apply()).reason, 'confirmation-required')
  h.authority.current = d => ({ ok: true, value: approval(d) })
  h.request.context.scope.protectedIds = ['searchShortcut']
  assert.equal((await h.apply()).reason, 'protected')
  h.request.context.scope.protectedIds = []
  const read = h.port.read
  h.port.read = keys => {
    h.authority.current = () => ({ ok: false, reason: 'expired' })
    return read(keys)
  }
  assert.equal((await h.apply()).reason, 'expired')
  assert.equal(h.writes.length, 0)
})

test('swapped bindings restore in one group after restart and preserve a distinct fallback and preference', async () => {
  const h = harness(swap, { searchShortcut: 'Shift+Space' }, { searchShortcut: 'Alt+Space' })
  const applied = await h.apply()
  assert.equal(applied.ok, true)
  assert.equal(h.writes.length, 1)
  assert.equal((await h.apply()).reason, 'conflict')
  const receipts = applied.value.map(item => ({ ids: [item.diffId], ref: item.compensationRef }))
  const restored = h.bind(receipts)
  for (const item of receipts.reverse())
    assert.equal((await restored.executor.compensate(item.ref, h.request)).value.state, 'restored')
  assert.equal(h.writes.length, 2)
  assert.equal(h.state.searchShortcut.saved, 'Shift+Space')
  assert.equal(h.state.searchShortcut.effective, 'Alt+Space')
})

test('P0-08: occupied registration is not retried; compensation failure returns observed per-item state, never raw errors', async () => {
  const h = harness(swap)
  let attempts = 0
  h.port.write = async () => {
    if (++attempts === 2) h.state.launchpadShortcut.effective = null
    throw Error('private-error')
  }
  const failed = await h.apply()
  assert.equal(failed.ok, false)
  assert.deepEqual(
    failed.partial.map(x => x.state),
    ['failed', 'failed']
  )
  const partial = await h.apply()
  assert.equal(partial.reason, 'partial')
  assert.equal(partial.partial[0].state, F2.compensationFailure)
  assert.equal(partial.partial[0].actual, null)
  assert.equal(partial.partial[1].actual.searchShortcut, 'Alt+Space')
  assert.equal(attempts, 2)
  assert.ok(!JSON.stringify(partial).includes('private-error'))
})

for (const key of [
  'fileDialogSearchEnabled',
  'windowPersistent',
  'desktopTileEnabled',
  'launchOnStartup',
  'windowMode',
])
  test(`${key}: readback and undo do not overwrite later edits`, async () => {
    const target = key === 'windowMode' ? 'large' : !initial[key]
    const h = harness({ [key]: target })
    const applied = await h.apply()
    assert.equal(applied.value[0].actual[key], target)
    const ref = applied.value[0].compensationRef
    h.state[key].saved = initial[key]
    assert.equal((await h.service.executor.compensate(ref, h.request)).reason, 'conflict')
    h.state[key].saved = target
    assert.equal(
      (await h.service.executor.compensate(ref, h.request)).value.actual[key],
      initial[key]
    )
  })

test('unavailable companion is unknown; split persistence failure restores service, failed restore is manual', async () => {
  const h = harness({ fileDialogSearchEnabled: true }, { fileDialogSearchEnabled: false })
  const k = 'fileDialogSearchEnabled'
  h.state[k].effective = null
  const s = await observeSettings(h.port, [k], version)
  assert.equal(s.effective[k], undefined)
  assert.deepEqual(s.unavailable, [k])
  assert.equal((await h.apply()).reason, 'unavailable')
  h.state[k].effective = false
  const write = h.port.write
  h.port.write = async (c, g, undo) => {
    if (undo) return write(c, g, undo)
    h.state[k].effective = true
    throw Error()
  }
  assert.equal((await h.apply()).ok, false)
  assert.equal(h.state[k].effective, false)
  h.port.write = async () => {
    h.state[k].effective = true
    throw Error()
  }
  assert.equal((await h.apply()).partial[0].state, 'manual')
})

test('W04 L4 file preferences cannot be injected into the generic executor, including in auto mode', async () => {
  const h = harness({ themeMode: 'dark' })
  const forged = {
    ...h.diffs[0],
    key: 'deleteIconSourceFile',
    id: 'setting:deleteIconSourceFile',
    risk: 'L4',
    target: true,
  }
  const service = createSettingsEffects(h.port, h.authority, [forged])
  h.request.context.mode = 'auto'
  assert.equal((await service.executor.apply([forged], h.request)).reason, 'protected')
  assert.equal(h.writes.length, 0)
})

test('restart-only settings and partial batches carry separate receipts without launching anything', async () => {
  const h = harness(
    { themeMode: 'dark', iconOpacity: 80 },
    { themeMode: 'light', iconOpacity: 100 }
  )
  h.state.themeMode.restart = true
  const write = h.port.write
  h.port.write = (c, g, r) => {
    if (c[0].key === 'iconOpacity') throw Error()
    return write(c, g, r)
  }
  const response = await h.apply()
  assert.equal(response.ok, false)
  assert.equal(response.partial[0].state, 'restart-required')
  assert.ok(response.partial[0].compensationRef)
  assert.equal(h.state.themeMode.effective, 'light')
  assert.equal(response.partial[1].state, 'failed')
})
