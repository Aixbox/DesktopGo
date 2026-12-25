import test from 'node:test'
import assert from 'node:assert/strict'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { F1, F2, fakeEffects } from '../contracts/tests/fixtures.ts'
import { createPlanCoordinator, restoreLayout } from './index.ts'
import { readLayoutStrict, writePersistedLayout } from '../../icon-grid/services/layoutStore.ts'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'

const context = F1.first.plan.context
const request = {
  context,
  callId: 'attempt',
  confirmation: null,
  signal: new AbortController().signal,
}
const ok = value => ({ ok: true, value })
function harness() {
  let journal = { version: 1, revision: 0, records: [] }
  const storage = {
    read: async () => structuredClone(journal),
    write: async (next, rev) => {
      assert.equal(rev, journal.revision)
      journal = next
    },
  }
  const events = []
  const values = structuredClone(F1.initial.settings)
  const host = {
    authority: {
      now: () => 10,
      current: () => ok({ callerId: 'local', version: 2, scope: context.scope, expiresAt: 100 }),
      consume: check => {
        events.push(`approve:${check.args.diff.id}`)
        return ok(null)
      },
    },
    resolve: async (row, d, direction) => {
      if (d.kind === 'setting' && values[d.key] !== (direction === 'submit' ? d.saved : d.target))
        return { ok: false, reason: 'conflict' }
      return ok({
        capability: {
          id: d.capabilityId ?? 'settings.apply',
          version: 1,
          risk: d.risk,
          recoverable: d.recovery !== 'none',
        },
        targetIds: d.targetIds ?? [d.key],
      })
    },
    settings: {
      apply: async diffs =>
        ok(
          diffs.map(d => {
            events.push(`write:${d.id}`)
            values[d.key] = d.target
            return {
              diffId: d.id,
              compensationRef: d.id,
              state: 'applied',
              actual: { [d.key]: d.target },
            }
          })
        ),
      compensate: async id => {
        const d = F1.first.plan.diffs.find(d => d.id === id)
        events.push(`undo:${id}`)
        values[d.key] = d.saved
        return ok({ diffId: id, state: 'restored', actual: { [d.key]: d.saved } })
      },
    },
  }
  const open = pipeline => createPlanCoordinator(host, { storage, pipeline })
  return { host, storage, events, values, open }
}
const settings = F1.first.preview.settings.diffs

test('P0-09: stale approval, revocation, duplicate windows, history and restart undo', async () => {
  const { events, values, open, host } = harness()
  const plans = open()
  const { value: first } = await plans.create(context, { changes: settings })
  const { value: second } = await plans.revise(first, { remove: ['theme'] })
  assert.equal((await plans.confirm(first, request, first.confirmations)).reason, 'conflict')
  assert.equal(
    (await plans.confirm(second, request, first.confirmations)).reason,
    'confirmation-required'
  )
  assert.equal(
    (await plans.submit(second, { ...request, context: { ...context, callerId: 'other' } })).reason,
    'denied'
  )
  const consume = host.authority.consume
  host.authority.consume = () => ({ ok: false, reason: 'denied' })
  assert.equal((await plans.confirm(second, request, second.confirmations)).reason, 'denied')
  host.authority.consume = consume
  assert.deepEqual(events, [])
  const results = await Promise.all(
    [plans, open()].map(p => p.confirm(second, request, second.confirmations))
  )
  assert.ok(results.some(r => r.ok))
  assert.equal((await open().confirm(second, request, second.confirmations)).value.state, 'applied')
  assert.equal(events.filter(e => e.startsWith('write')).length, 2)
  assert.equal((await open().history()).value.length, 1)
  assert.equal((await plans.clear('s1')).reason, 'confirmation-required')
  values.themeMode = 'dark'
  assert.equal(
    (await open().confirm(second, request, second.confirmations, 'undo')).value.state,
    'undone'
  )
  assert.deepEqual(events.slice(-2), ['undo:size', 'undo:mode'])
  assert.deepEqual(values, { ...F1.initial.settings, themeMode: 'dark' })
})
for (const failed of [false, true])
  test(`P0-10: W05 partial result compensation failure=${failed}`, async () => {
    const { open, host } = harness()
    host.settings = fakeEffects(failed)
    const p = open(),
      { value: plan } = await p.create(context, { changes: settings.slice(0, 2) })
    const result = await p.confirm(plan, request, plan.confirmations)
    assert.equal(result.ok, false)
    assert.equal(result.partial.state, failed ? 'partial' : 'failed')
    assert.equal(
      result.partial.outcomes.find(o => o.diffId === 'mode').state,
      failed ? F2.compensationFailure : 'restored'
    )
    assert.equal(result.partial.outcomes.find(o => o.diffId === 'size').state, 'failed')
  })

test('F1: measured target, drag Git, local revision, cascade deselection, cancel and reopen', async () => {
  const { open } = harness()
  const calls = []
  const pipeline = {
    measure: async settings => {
      calls.push(['measure', settings.target])
      return F1.first.preview.measurement
    },
    build: async ({ ref, previous }) => {
      calls.push(['build', ref.revision])
      const step = [F1.first, F1.dragged, F1.final][ref.revision - 1]
      if (ref.revision > 1)
        assert.deepEqual(previous.draft.scrollGroups[0].itemIds, ['git', 'browser'])
      return { ...step.preview, actions: step.plan.diffs.filter(d => d.kind === 'action') }
    },
  }
  const p = open(pipeline)
  const changes = F1.first.plan.diffs
  const { value: first } = await p.create(context, {
    changes,
    layoutIds: changes.filter(d => d.kind === 'action').map(d => d.id),
  })
  assert.deepEqual(
    calls.map(c => c[0]),
    ['measure', 'build']
  )
  const edit = { ...F1.dragged.preview.edits[0], planId: first.planId }
  assert.equal((await p.edit({ ...edit, geometryKey: 'old' })).reason, 'conflict')
  const { value: second } = await p.edit(edit)
  assert.equal((await p.edit(edit)).reason, 'conflict')
  const { value: third } = await p.revise(second, {
    remove: ['theme'],
    changes: [F1.final.plan.diffs.find(d => d.id === 'game')],
  })
  assert.deepEqual(third.selectedDiffIds, F1.final.plan.selectedDiffIds)
  assert.equal((await p.preview(third)).value.edits.length, 1)
  const { value: fourth } = await p.revise(third, { deselect: ['mode'] })
  assert.deepEqual(fourth.selectedDiffIds, ['size'])
  assert.equal((await p.preview(fourth)).value, null)
  await p.cancel(fourth)
  assert.equal((await p.confirm(fourth, request, fourth.confirmations)).reason, 'cancelled')
  assert.equal((await p.reopen(fourth)).value.revision, 5)
})

test('three-way inverse preserves independent slot edits; touched slots conflict', () => {
  const before = F1.initial.paged,
    after = { ...before, slots: ['git', 'vscode', 'steam', 'browser'] }
  const restored = restoreLayout(before, after, {
    ...after,
    slots: ['git', 'vscode', 'browser', 'steam'],
  })
  assert.deepEqual(restored.slots, ['vscode', 'git', 'browser', 'steam'])
  assert.throws(
    () => restoreLayout(before, after, { ...after, slots: ['browser', 'vscode', 'steam', 'git'] }),
    /conflict/
  )
})

function mockStorage(t) {
  globalThis.window = { crypto: globalThis.crypto }
  setLayoutHistoryPaused(true)
  t.after(() => {
    clearMocks()
    delete globalThis.window
    setLayoutHistoryPaused(false)
  })
  const db = new Map()
  mockIPC((name, { key, payload, expectedRevision }) => {
    if (name === 'get_layout_payload') return db.get(key) ?? null
    assert.equal(name, 'set_layout_payload')
    assert.equal(expectedRevision, JSON.parse(db.get(key) ?? '{}').revision ?? 0)
    db.set(key, payload)
  })
}

test('resource failure compensates both the real target layout and injected settings; source mode and Dock stay intact', async t => {
  mockStorage(t)
  const { host, values } = harness()
  await writePersistedLayout(F1.initial.paged, 'paged', 0, false)
  await writePersistedLayout(F1.initial.scroll, 'scroll', 0, false)
  const baseline = await readLayoutStrict('scroll')
  const paged = await readLayoutStrict('paged')
  const pipeline = {
    measure: async () => F1.final.preview.measurement,
    build: async ({ selected }) => ({
      mode: 'scroll',
      draft: F1.final.preview.draft,
      original: baseline,
      actions: selected,
    }),
  }
  const p = createPlanCoordinator(host, { pipeline })
  let executed = false
  host.actions = {
    apply: async diff => {
      executed = true
      assert.equal(values.launchpadGridViewMode, 'scroll')
      assert.deepEqual(
        (await readLayoutStrict('scroll')).scrollGroups,
        F1.final.preview.draft.scrollGroups
      )
      return { ok: false, reason: 'failed', partial: { diffId: diff.id, state: 'failed' } }
    },
  }
  const changes = F1.final.plan.diffs
  const extra = {
    ...changes.find(d => d.id === 'move-steam'),
    id: 'resource',
    dependsOn: ['move-steam'],
  }
  const { value: plan } = await p.create(context, {
    changes: [...changes, extra],
    layoutIds: changes.filter(d => d.kind === 'action').map(d => d.id),
  })
  const result = await p.confirm(plan, request, plan.confirmations)
  assert.equal(executed, true, JSON.stringify(result))
  assert.equal(result.partial.state, 'failed')
  assert.ok(
    result.partial.outcomes.every(
      o => o.state === (o.diffId === 'resource' ? 'failed' : 'restored')
    )
  )
  assert.deepEqual(values, F1.initial.settings)
  assert.deepEqual(await readLayoutStrict('paged'), paged)
  const actual = await readLayoutStrict('scroll')
  assert.deepEqual(actual.scrollGroups, baseline.scrollGroups)
  assert.deepEqual(actual.dockKeys, baseline.dockKeys)
})

test('SQLite CAS journal and real layout writer: another window conflicts, fresh revision writes and restores once', async t => {
  mockStorage(t)
  const { host } = harness()
  await writePersistedLayout({ ...F1.initial.paged, columns: 4, pageSize: 4 }, 'paged', 0, false)
  const pipeline = {
    measure: async () => F1.first.preview.measurement,
    build: async ({ selected }) => {
      const original = await readLayoutStrict('paged')
      return {
        original,
        mode: 'paged',
        actions: selected,
        draft: {
          ...original,
          placements: undefined,
          coordinates: undefined,
          slots: ['git', 'vscode', 'steam', 'browser'],
        },
      }
    },
  }
  const p = createPlanCoordinator(host, { pipeline })
  const action = {
    ...F1.first.plan.diffs.find(d => d.id === 'move-git'),
    dependsOn: [],
    targetIds: ['git', 'vscode'],
  }
  const { value: one } = await p.create(context, { changes: [action], layoutIds: [action.id] })
  const live = await readLayoutStrict('paged')
  await writePersistedLayout(
    { ...live, placements: undefined, slots: ['vscode', 'steam', 'git', 'browser'] },
    'paged',
    live.revision,
    false
  )
  assert.equal((await p.confirm(one, request, one.confirmations)).reason, 'conflict')
  const { value: two } = await p.revise(one, { remeasure: true })
  const applied = await p.confirm(two, request, two.confirmations)
  assert.equal(applied.ok, true, JSON.stringify(applied))
  assert.equal((await p.confirm(two, request, two.confirmations)).value.state, 'applied')
  assert.equal((await readLayoutStrict('paged')).revision, live.revision + 2)
  const restarted = createPlanCoordinator(host)
  assert.equal(
    (await restarted.confirm(two, request, two.confirmations, 'undo')).value.state,
    'undone'
  )
  assert.deepEqual((await readLayoutStrict('paged')).slots, ['vscode', 'steam', 'git', 'browser'])
})
