import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { F1 } from '../contracts/tests/fixtures.ts'
import { createPlanCoordinator } from './index.ts'
import { writePersistedLayout, readLayoutStrict } from '../../icon-grid/services/layoutStore.ts'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'

const ok = value => ({ ok: true, value })
const context = F1.first.plan.context
const request = {
  context,
  signal: new AbortController().signal,
  confirmation: null,
  callId: 'write-1',
}
const query = { ...request, callId: 'read-1' }
const settings = F1.first.preview.settings.diffs.slice(0, 2)
function setup() {
  const data = {
    journal: { version: 1, revision: 0, records: [] },
    failFinal: false,
    values: structuredClone(F1.initial.settings),
    writes: 0,
    undos: 0,
    inspections: 0,
    consumes: 0,
  }
  const storage = {
    read: async () => structuredClone(data.journal),
    write: async (next, rev) => {
      if (data.journal.revision !== rev) throw new Error('CAS')
      if (data.failFinal && next.records[0]?.plan.state !== 'applying')
        throw new Error('lost final log')
      data.journal = structuredClone(next)
    },
  }
  const host = {
    authority: {
      now: () => 1,
      current: () => ok({ scope: context.scope, callerId: 'local', version: 2, expiresAt: 20 }),
      consume: () => {
        data.consumes++
        return ok(null)
      },
    },
    resolve: async (_, d) =>
      ok({
        capability: {
          id: d.capabilityId ?? 'settings.apply',
          version: 1,
          risk: d.risk,
          recoverable: true,
        },
        targetIds: d.targetIds ?? [d.key],
      }),
    settings: {
      apply: async diffs =>
        ok(
          diffs.map(d => {
            data.writes++
            data.values[d.key] = d.target
            return {
              diffId: d.id,
              state: 'applied',
              actual: { [d.key]: d.target },
              compensationRef: d.id,
            }
          })
        ),
      compensate: async id => {
        const d = settings.find(s => s.id === id)
        data.undos++
        data.values[d.key] = d.saved
        return ok({ diffId: id, state: 'restored', actual: { [d.key]: d.saved } })
      },
    },
    interrupted: async attempt => attempt.callId === 'write-1',
    inspect: async (d, req, row) => {
      data.inspections++
      assert.equal(req.callId, 'read-1')
      assert.equal(req.confirmation, null)
      const state =
        data.values[d.key] === d.target
          ? 'applied'
          : row.approved.at(-1).direction === 'undo'
            ? 'restored'
            : 'skipped'
      return {
        state,
        diffId: d.id,
        actual: { [d.key]: data.values[d.key] },
        compensationRef: state === 'applied' ? d.id : undefined,
      }
    },
  }
  const open = pipeline => createPlanCoordinator(host, { storage, pipeline })
  async function interrupted() {
    const p = open(),
      { value: plan } = await p.create(context, { changes: settings })
    data.failFinal = true
    const result = await p.confirm(plan, request, plan.confirmations)
    assert.equal(result.reason, 'partial')
    assert.equal(data.journal.records[0].plan.state, 'applying')
    data.failFinal = false
    return plan
  }
  return { host, data, open, interrupted }
}

test('lost final log after write and after undo: reopen, inspect actual effects, never replay or consume a second time', async () => {
  const { open, data, interrupted } = setup(),
    plan = await interrupted()
  const recovered = await open().reconcile(plan, query)
  assert.equal(recovered.value.state, 'applied')
  assert.ok(recovered.value.undoRef)
  assert.equal(data.writes, 2)
  assert.equal(data.consumes, 2)
  assert.equal(data.inspections, 2)
  assert.equal((await open().reconcile(plan, query)).reason, 'conflict')
  data.failFinal = true
  assert.equal((await open().confirm(plan, request, plan.confirmations, 'undo')).reason, 'partial')
  data.failFinal = false
  const result = await open().reconcile(plan, query)
  assert.equal(result.value.state, 'undone')
  assert.equal(result.value.undoRef, null)
  assert.equal(data.undos, 2)
  assert.equal(data.inspections, 4)
  assert.equal(data.consumes, 4)
  assert.ok(result.value.outcomes.every(o => o.state === 'restored'))
  assert.equal((await open().clear(context.sessionId)).value, 1)
})

test('pre-write fence and partial batch: old skipped markers are not evidence', async () => {
  for (const written of [0, 1, 2]) {
    const { open, data, interrupted } = setup(),
      plan = await interrupted()
    const row = data.journal.records[0]
    row.receipts = []
    row.plan.outcomes = settings.map(d => ({ diffId: d.id, state: 'skipped' }))
    for (const d of settings.slice(written)) data.values[d.key] = d.saved
    const result = await open().reconcile(plan, query)
    const actual = result.value ?? result.partial
    assert.equal(actual.state, ['failed', 'partial', 'applied'][written])
    assert.deepEqual(
      actual.outcomes.map(o => o.state),
      settings.map((_, i) => (i < written ? 'applied' : 'skipped'))
    )
    assert.equal(Boolean(actual.undoRef), written === 2)
    assert.equal(data.writes, 2)
    assert.equal(data.undos, 0)
  }
})

test('actual paused executor cannot be superseded by another window or an idle check', async () => {
  const { host, open, data } = setup()
  const { value: plan } = await open().create(context, { changes: settings })
  let start, release
  const wait = new Promise(resolve => {
      start = resolve
    }),
    block = new Promise(resolve => {
      release = resolve
    })
  const apply = host.settings.apply
  host.settings.apply = async diffs => {
    start()
    await block
    return apply(diffs)
  }
  const running = open().confirm(plan, request, plan.confirmations)
  await wait
  try {
    assert.equal((await open().reconcile(plan, query)).reason, 'conflict')
    assert.equal(data.inspections, 0)
  } finally {
    release()
  }
  assert.equal((await running).value.state, 'applied')
})

test('recovery requires trusted liveness, matching version, caller, scope and unexpired permission; CAS wins over a stale read', async () => {
  const { open, data, host, interrupted } = setup(),
    plan = await interrupted()
  const check = (patch = {}) =>
    open().reconcile(plan, { ...query, context: { ...context, ...patch } })
  assert.equal((await check({ callerId: 'other' })).reason, 'denied')
  assert.equal((await check({ sessionId: 's2' })).reason, 'denied')
  assert.equal((await check({ scope: { ...context.scope, allowedIds: [] } })).reason, 'denied')
  assert.equal((await open().reconcile({ ...plan, revision: 9 }, query)).reason, 'conflict')
  host.authority.now = () => 21
  assert.equal((await check()).reason, 'expired')
  host.authority.now = () => 1
  const idle = host.interrupted
  delete host.interrupted
  assert.equal((await check()).reason, 'unavailable')
  host.interrupted = async () => false
  assert.equal((await check()).reason, 'conflict')
  assert.equal(data.inspections, 0)
  host.interrupted = idle
  const inspect = host.inspect
  host.inspect = async (...args) => {
    data.journal.revision++
    return inspect(...args)
  }
  assert.equal((await check()).reason, 'conflict')
  assert.equal(data.journal.records[0].plan.state, 'applying')
})

test('missing evidence, mismatching readback or missing receipt remains manual, never an inferred success', async () => {
  for (const issue of ['missing', 'receipt', 'mismatch']) {
    const { open, data, host, interrupted } = setup(),
      plan = await interrupted()
    if (issue === 'missing') delete host.inspect
    if (issue === 'receipt') {
      data.journal.records[0].receipts = []
      host.inspect = async d => ({ diffId: d.id, state: 'applied', actual: data.values })
    }
    if (issue === 'mismatch')
      host.inspect = async d => ({ diffId: d.id, state: 'applied', actual: {} })
    const result = await open().reconcile(plan, query)
    assert.equal(result.reason, 'partial')
    assert.ok(result.partial.outcomes.every(o => o.state === 'manual'))
    assert.equal(result.partial.undoRef, null)
    assert.equal(data.undos, 0)
    assert.equal((await open().clear(context.sessionId, true)).value, 1)
  }
})

test('layout recovery reads the actual CAS revision before claiming the write and retains its inverse', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  setLayoutHistoryPaused(true)
  t.after(() => {
    clearMocks()
    delete globalThis.window
    setLayoutHistoryPaused(false)
  })
  const db = new Map()
  let writes = 0
  mockIPC((name, { key, payload }) => {
    if (name === 'get_layout_payload') return db.get(key) ?? null
    writes++
    db.set(key, payload)
  })
  const { open, data } = setup()
  await writePersistedLayout({ ...F1.initial.paged, columns: 4, pageSize: 4 }, 'paged', 0, false)
  const original = await readLayoutStrict('paged')
  const pipeline = {
    measure: async () => F1.first.preview.measurement,
    build: async ({ selected }) => ({
      mode: 'paged',
      actions: selected,
      original,
      draft: { ...original, placements: undefined, slots: ['git', 'vscode', 'steam', 'browser'] },
    }),
  }
  const d = { ...F1.first.plan.diffs.find(d => d.id === 'move-git'), dependsOn: [] }
  const { value: plan } = await open(pipeline).create(context, { changes: [d], layoutIds: [d.id] })
  data.failFinal = true
  assert.equal((await open().confirm(plan, request, plan.confirmations)).reason, 'partial')
  data.failFinal = false
  data.journal.records[0].receipts = []
  const recovered = await open().reconcile(plan, query)
  assert.ok(recovered.value.undoRef)
  assert.equal(writes, 2)
  data.failFinal = true
  await open().confirm(plan, request, plan.confirmations, 'undo')
  data.failFinal = false
  assert.equal((await open().reconcile(plan, query)).value.state, 'undone')
  assert.equal(writes, 3)
})
