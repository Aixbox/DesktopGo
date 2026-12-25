import test from 'node:test'
import assert from 'node:assert/strict'
import * as api from '../index'
import { F1, F2, F3, F4, fakeHost, fakeEffects, fakePlans, fakeUsage, fakeLookup } from './fixtures'
test('F3: test-only lookup refuses unapproved and late results', async () => {
  const { request } = setup()
  assert.deepEqual(await fakeLookup('trusted').lookup('web1', request), api.success([F3.trusted]))
  assert.deepEqual(await fakeLookup('trusted').lookup('private', request), api.refuse('denied'))
  assert.deepEqual(await fakeLookup('late').lookup('web1', request), api.refuse('expired'))
})
const roundTrip = value => JSON.parse(JSON.stringify(value))
function setup() {
  const host = fakeHost()
  const registry = api.createCapabilityRegistry(host.authority)
  const off = host.register(registry)
  return { ...host, registry, off }
}

test('v1: data-only fixtures, no production doubles or implicit capabilities', async () => {
  assert.equal(api.AI_CONTRACT_VERSION, 1)
  for (const fixture of [F1, F2, F3, F4]) assert.deepEqual(roundTrip(fixture), fixture)
  assert.equal(api.fakeHost, undefined)
  const { authority, request, call } = fakeHost()
  const registry = api.createCapabilityRegistry(authority)
  assert.deepEqual(registry.list(), [])
  assert.deepEqual(await registry.execute(call, request), api.refuse('unavailable'))
})
test('F1: revision lineage preserves manual changes, baseline and protected layout', async () => {
  const { first, dragged, final, initial, undo } = F1
  const moved = p =>
    p.plan.diffs.filter(d => d.capabilityId === 'layout.move').map(d => d.targetIds[0])
  assert.deepEqual(moved(first), ['vscode', 'git', 'steam'])
  assert.deepEqual(moved(dragged), ['vscode', 'steam'])
  assert.deepEqual(moved(final), moved(dragged))
  assert.equal(final.preview.draft.scrollGroups[2].name, '娱乐')
  assert.deepEqual(final.preview.edits, dragged.preview.edits)
  assert.deepEqual(final.preview.settings.target, {
    launchpadGridViewMode: 'scroll',
    iconSize: 'small',
  })
  for (const { plan, preview } of [first, dragged, final]) {
    assert.deepEqual((await fakePlans.get(plan)).value, plan)
    assert.deepEqual(preview.original, initial.scroll)
    assert.deepEqual(preview.draft.dockKeys, initial.scroll.dockKeys)
    assert.deepEqual(
      preview.draft.scrollGroups.flatMap(g => g.itemIds).sort(),
      [...initial.paged.slots].sort()
    )
    assert.ok(plan.diffs.every(d => d.dependsOn.every(id => plan.selectedDiffIds.includes(id))))
  }
  assert.deepEqual(undo, initial)
  assert.equal((await fakePlans.get({ planId: 'missing', revision: 1 })).reason, 'missing')
})
test('F2: validate is pure, exact local approval used once; removal disables execution', async () => {
  const { registry, call, request, state, off } = setup()
  assert.equal(registry.list()[0].parameters.additionalProperties, false)
  assert.equal((await registry.validate(call, request)).ok, true)
  assert.equal(state.consumed, false)
  assert.deepEqual(await registry.execute(call, request), api.success(1))
  assert.equal((await registry.execute(call, request)).reason, 'confirmation-required')
  off()
  assert.equal((await registry.execute(call, request)).reason, 'unavailable')
  assert.equal(state.writes, 1)
})
for (const [reason, mutate] of [
  ['invalid', h => (h.call.args.approved = true)],
  ['invalid', h => delete h.call.args.to],
  ['unsupported-version', h => h.call.version++],
  ['protected', h => (h.call.args.id = 'pin')],
  ['denied', h => (h.call.args.id = 'other')],
  ['denied', h => (h.request.context.mode = 'suggest')],
  ['denied', h => (h.request.context.callerId = 'external')],
  ['denied', h => h.request.context.authorizationVersion++],
  ['expired', h => (h.state.now = 200)],
  ['conflict', h => (h.state.baseline = F2.changedBaseline)],
  ['conflict', h => (h.call.args.to = 'game')],
  ['cancelled', h => (h.request.signal = AbortSignal.abort())],
  ['confirmation-required', h => (h.request.confirmation = F2.old)],
  ['confirmation-required', h => (h.request.confirmation = null)],
  [
    'failed',
    h =>
      (h.authority.current = () => {
        throw Error('private path and key')
      }),
  ],
])
  test(`F2: fail closed (${reason}) ${mutate}`, async () => {
    const h = setup()
    mutate(h)
    assert.deepEqual(await h.registry.execute(h.call, h.request), api.refuse(reason))
    assert.equal(h.state.writes, 0)
  })
test('automatic operation needs explicit grant and never applies to CLI', async () => {
  const { request, call, registry, state } = setup()
  request.context.mode = 'auto'
  request.confirmation = null
  assert.equal((await registry.execute(call, request)).reason, 'confirmation-required')
  state.automaticOperations.push(call.id)
  request.context.source = 'cli'
  assert.equal((await registry.execute(call, request)).reason, 'confirmation-required')
  request.context.source = 'automation'
  assert.deepEqual(await registry.execute(call, request), api.success(1))
})
test('F2: simulated second step and compensation failure, duplicated window message', async () => {
  const { request } = setup()
  const inbox = api.createEventInbox()
  const message = {
    version: 1,
    messageId: 'event1',
    taskId: 't1',
    kind: 'request-apply',
    plan: { planId: 'p1', revision: 3 },
  }
  assert.equal(inbox({ ...message, version: 2 }), false)
  assert.equal(inbox(message), true)
  assert.equal(inbox(roundTrip(message)), false)
  assert.equal(new Set(F2.question.candidateIds).size, 2)
  assert.equal(F2.shortcuts.launchpadShortcut, F2.shortcuts.searchShortcut)
  for (const fail of [false, true]) {
    const effects = fakeEffects(fail)
    const result = await effects.apply(F1.final.preview.settings.diffs, request)
    assert.deepEqual(
      result.partial.map(i => i.state),
      F2.expected
    )
    const restored = await effects.compensate(result.partial[0].compensationRef, request)
    assert.equal(
      restored.ok ? restored.value.state : restored.partial.state,
      fail ? F2.compensationFailure : 'restored'
    )
  }
})
test('F3: fixed public query, two references, no private items; late and conflicting responses', () => {
  assert.deepEqual(
    F3.consent.queries.map(q => q.keywords),
    F3.expectedQueries
  )
  assert.deepEqual(F3.consent.queries[0].objectIds, ['db', 'db2'])
  assert.equal(F3.conflict.categoryId, null)
  assert.ok(F3.late.queriedAt > F3.revokedAt)
  assert.equal(F3.timeout.reason, 'timeout')
  assert.ok(!JSON.stringify(F3.trusted).includes(F3.malicious))
})
test('F4: P0-21 request IDs deduplicate replay; caches do not inflate totals', async () => {
  const events = [...F4.events, F4.archive, F4.duplicate]
  const requests = new Map(
    events.filter(e => e.kind === 'model').map(e => [e.requestId, e.reported])
  )
  const { totals } = (await fakeUsage.load({ sessionRef: 'anon1' })).value
  assert.equal(requests.size, totals.requests)
  for (const key of ['inputTokens', 'outputTokens', 'cachedTokens', 'cacheWriteTokens'])
    assert.equal(
      [...requests.values()].reduce((n, r) => n + r[key], 0),
      totals[key]
    )
  assert.equal(totals.inputTokens + totals.outputTokens, 1200)
  assert.equal(events.filter(e => e.disposition === 'sent').length, totals.searches)
  assert.equal(events.filter(e => e.disposition === 'cache').length, totals.searchCacheHits)
  assert.equal(F4.extra.filter(e => e.missing.length).length, F4.extended.incomplete)
  assert.equal((await fakeUsage.clear({}, '')).reason, 'confirmation-required')
})
