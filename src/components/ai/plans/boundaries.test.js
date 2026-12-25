import assert from 'node:assert/strict'
import test from 'node:test'
import { F1 } from '../contracts/tests/fixtures.ts'
import { createPlanCoordinator } from './index.ts'
import { selectSavedPlan, updatePlan } from '../aiSessionRun.ts'
import { loadAiOrganizeSessions, saveAiOrganizeSessions } from '../../../lib/aiOrganizeSessions.ts'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'

const context = { ...F1.first.plan.context, source: 'scene' }
const action = { ...F1.first.plan.diffs.find(d => d.id === 'move-git'), dependsOn: [] }
const ok = value => ({ ok: true, value })
function fixture() {
  let journal = { version: 1, revision: 0, records: [] }
  const calls = []
  const storage = {
    read: async () => journal,
    write: async (next, rev) => {
      assert.equal(rev, journal.revision)
      journal = next
    },
  }
  const host = {
    authority: {
      now: () => 10,
      current: () =>
        ok({
          callerId: 'local',
          version: 2,
          scope: context.scope,
          expiresAt: 100,
          automaticOperations: ['layout.move'],
        }),
      consume: check => {
        calls.push(`confirm:${check.args.diff.id}`)
        return ok(null)
      },
    },
    resolve: async (_, d) =>
      ok({
        capability: {
          id: d.capabilityId,
          version: 1,
          risk: d.risk,
          recoverable: d.recovery !== 'none',
          automatic: true,
        },
        targetIds: d.targetIds,
      }),
    actions: {
      apply: async d => {
        calls.push(`write:${d.id}`)
        return ok({ diffId: d.id, state: 'applied', compensationRef: d.id })
      },
      compensate: async ref => {
        calls.push(`undo:${ref}`)
        return ok({ diffId: ref, state: 'restored' })
      },
    },
  }
  const p = createPlanCoordinator(host, { storage, limit: 1 })
  const request = {
    context,
    signal: new AbortController().signal,
    callId: 'run',
    confirmation: null,
  }
  return { p, host, calls, request, storage }
}
test('scene effects: bind credentials to caller, reject protected/secret changes and unknown actions before writing', async () => {
  const { p, host, calls, request } = fixture()
  assert.equal((await p.create(context, { changes: [] })).value, null)
  assert.equal(
    (await p.create(context, { changes: [{ ...action, targetIds: ['pin'] }] })).reason,
    'protected'
  )
  assert.equal(
    (await p.create(context, { changes: [{ ...action, after: 'C:\\Private\\secret.txt' }] }))
      .reason,
    'protected'
  )
  assert.equal(
    (await p.create(context, { changes: [{ ...action, dependsOn: [action.id] }] })).reason,
    'invalid'
  )
  const { value: plan } = await p.create(context, { changes: [action] })
  const resolve = host.resolve
  host.resolve = async (...args) => ok({ ...(await resolve(...args)).value, crossMode: true })
  assert.equal((await p.confirm(plan, request, plan.confirmations)).reason, 'protected')
  host.resolve = async () => ({ ok: false, reason: 'unavailable' })
  assert.equal((await p.confirm(plan, request, plan.confirmations)).reason, 'unavailable')
  assert.deepEqual(calls, [])
})
test('automatic grant never applies to CLI or irreversible actions and expires before effects', async () => {
  for (const source of ['scene', 'cli']) {
    const { p, host, calls, request } = fixture()
    request.context = { ...context, mode: 'auto', source }
    const { value: plan } = await p.create(request.context, { changes: [action] })
    host.authority.now = () => 101
    assert.equal((await p.submit(plan, request)).reason, 'expired')
    host.authority.now = () => 20
    assert.equal((await p.submit(plan, request)).ok, source === 'scene')
    assert.deepEqual(calls, source === 'scene' ? ['write:move-git'] : [])
    const irreversible = { ...action, id: 'start', risk: 'L3', recovery: 'none' }
    const { value: combined } = await p.create(request.context, { changes: [action, irreversible] })
    assert.equal(
      (await p.confirm(combined, request, combined.confirmations)).reason,
      'confirmation-required'
    )
    const { value: isolated } = await p.revise(combined, { deselect: [action.id] })
    assert.equal((await p.submit(isolated, request)).reason, 'confirmation-required')
    if (source === 'scene') assert.equal((await p.get(plan)).value.state, 'applied')
  }
})
test('timeout after a resource write queries actual state and compensates in reverse order without retrying', async () => {
  const { p, host, calls, request } = fixture()
  const actions = [
    action,
    { ...action, id: 'next', dependsOn: [action.id] },
    { ...action, id: 'last', dependsOn: ['next'] },
  ]
  const { value: plan } = await p.create(context, { changes: actions })
  const apply = host.actions.apply
  host.actions.apply = async d => {
    const result = await apply(d)
    if (d.id === 'next') throw new Error('private')
    return result
  }
  host.inspect = async d => {
    calls.push('inspect')
    return { diffId: d.id, state: 'applied', compensationRef: d.id }
  }
  const result = await p.confirm(plan, request, plan.confirmations)
  assert.equal(result.ok, false)
  assert.deepEqual(calls.slice(3), [
    'write:move-git',
    'write:next',
    'inspect',
    'undo:next',
    'undo:move-git',
  ])
  assert.equal(result.partial.outcomes.find(o => o.diffId === 'last').state, 'skipped')
  assert.equal(JSON.stringify(result).includes('private'), false)
  assert.equal((await p.confirm(plan, request, plan.confirmations)).reason, 'conflict')
})
test('old session snapshots and new journal references round trip without retaining approval data', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  let payload
  mockIPC((name, args) => {
    if (name === 'set_layout_payload') payload = args.payload
    else return payload
  })
  const old = {
    id: 'old',
    groups: [],
    layout: F1.initial.paged,
    layoutVersion: 'b5',
    createdAt: 1,
    runId: 'r',
    leftover: [],
    prompt: 'build',
  }
  const original = {
    id: 's',
    title: 'test',
    messages: [],
    createdAt: 1,
    updatedAt: 2,
    snapshots: [old, { ...old, id: 'new' }],
  }
  const planRef = { planId: 'local', revision: 3 }
  const session = updatePlan(original, 'new', old.layout, [], planRef)
  await saveAiOrganizeSessions([session])
  const [saved] = await loadAiOrganizeSessions()
  assert.equal(saved.snapshots[0].planRef, undefined)
  assert.deepEqual(saved.snapshots[1].planRef, planRef)
  const current = {
    scope: 'paged',
    layout: old.layout,
    version: 'b5',
    icons: old.layout.items.map(i => ({ key: i.key })),
  }
  assert.equal(selectSavedPlan(saved.snapshots[0], current).layoutVersion, 'b5')
  assert.throws(
    () => selectSavedPlan(saved.snapshots[1], { ...current, scope: 'scroll' }),
    /布局模式/
  )
  assert.equal(
    selectSavedPlan(saved.snapshots[1], { ...current, version: 'b6' }).planRef,
    undefined
  )
})
