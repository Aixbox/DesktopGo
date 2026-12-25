import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { F3 } from '../contracts/tests/fixtures.ts'
import { createCapabilityRegistry } from '../contracts/index.ts'
import {
  createWebSettings,
  createWebTask,
  createWebHost,
  defaults,
  decide,
  operation,
} from './index.ts'

const hits = [{ ...F3.trusted.sources[0], summary: 'DBeaver is a database manager.' }]
const ok = { sent: true, error: null, hits }
const categories = [
  { id: 'dev', name: '开发工具', destinationId: 'database' },
  { id: 'other', name: '其他', destinationId: null },
  { id: 'games', name: '游戏', destinationId: null },
]
const items = F3.objects.map(([objectId, name]) => ({
  objectId,
  name,
  visibility: objectId === 'private' ? 'private' : 'public-app',
}))
const app = name => ({ objectId: name, name, visibility: 'public-app' })
function setup(options = {}) {
  const data = new Map(),
    events = [],
    queries = [],
    saves = []
  const store = {
    user: { entries: [{ name: 'Git', category: '其他' }], deletedBuiltinNames: [] },
    async load() {
      return structuredClone(this.user)
    },
    async builtins() {
      return options.builtins ?? [{ name: 'Steam', category: '游戏' }]
    },
    async save(next) {
      saves.push(next)
      this.user = next
    },
  }
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  }
  const runtime = {
    async status() {
      return { verified: !options.missing, keyConfigured: true }
    },
    async search(product, budget, signal, review) {
      queries.push(product)
      return options.response ? options.response(product, signal, budget, review) : ok
    },
  }
  const settings = createWebSettings(storage, runtime, store)
  const configure = (mode, budget = defaults) =>
    settings.configure(mode, budget, settings.config().version)
  if (options.mode) configure(options.mode, { ...defaults, ...options.budget })
  const list = options.items ?? items
  const controller = new AbortController()
  const context = {
    taskId: 't1',
    sessionId: 's1',
    callerId: 'assistant',
    source: 'chat',
    mode: 'collaborate',
    layoutMode: 'paged',
    containerId: null,
    selectedIds: [],
    locked: false,
    baseline: 'b1',
    authorizationVersion: 2,
    scope: {
      allowedIds: list.map(i => i.objectId),
      protectedIds: ['protected'],
      operations: [operation],
    },
  }
  const request = { context, callId: 'tool1', confirmation: null, signal: controller.signal }
  const usage = {
    async record(e) {
      events.push(e)
      return { ok: true, value: null }
    },
  }
  const open = (overrides = {}) =>
    createWebTask(settings, {
      context,
      purpose: 'organize',
      noWeb: false,
      items: list,
      categories,
      sessionRef: 'anon1',
      signal: controller.signal,
      current: () => true,
      usage,
      ...overrides,
    })
  return {
    open,
    request,
    settings,
    configure,
    controller,
    store,
    data,
    queries,
    saves,
    events,
    usage,
  }
}
const ids = t => t.consent().queries.map(q => q.queryId)
const identity = { name: 'DbGate', vendor: 'DbGate Team', host: 'dbgate.org' }
const manualHit = {
  title: 'DbGate',
  url: 'https://dbgate.org/',
  summary: 'DbGate Team database manager',
}
const actualBuiltins = Array.from(
  readFileSync(
    new URL('../../../../src-tauri/src/agent/icon_categories.rs', import.meta.url),
    'utf8'
  )
    .split('const BUILTIN_ICON_CATEGORIES:')[1]
    .split('];')[0]
    .matchAll(/\("([^"]+)", "([^"]+)"\)/g),
  ([, name, category]) => ({ name, category })
)
const unknown = () => ({ ...app('DbGate'), visibility: 'unverified', application: true })
test('WEB-02–05: outside both real tables, verified manually, separate one-shot permission even in auto', async () => {
  assert.ok(actualBuiltins.some(r => r.name === 'DBeaver'))
  assert.ok(!actualBuiltins.some(r => r.name === 'DbGate'))
  const f = setup({
    mode: 'public-auto',
    items: [app('DBeaver'), unknown(), { ...unknown(), objectId: 'copy' }],
    builtins: actualBuiltins,
    response: (name, signal, budget, review) => {
      assert.equal(name, 'DbGate')
      assert.equal(signal.aborted, false)
      assert.equal(budget.numResults, 3)
      assert.deepEqual(review, { ...identity, expiresAt: review.expiresAt })
      return { ...ok, hits: [manualHit] }
    },
  })
  const task = await f.open()
  assert.equal(task.evidence().find(c => c.product === 'DBeaver').origin, 'local')
  assert.deepEqual(ids(task), [])
  assert.equal(task.reviewList().length, 2)
  assert.equal(task.verify('DbGate', identity).ok, true)
  const stale = ids(task)
  assert.equal(task.verify('copy', identity).ok, true)
  assert.equal(task.approve(stale).ok, false)
  const c = task.consent()
  assert.equal(c.provider, 'Exa (api.exa.ai)')
  assert.equal(c.policy, 'ask')
  assert.deepEqual(c.allowedQueryIds, [])
  assert.equal(c.queries.length, 1)
  assert.equal(c.queries[0].keywords, 'DbGate DbGate Team 软件用途')
  assert.deepEqual(c.queries[0].objectIds, ['DbGate', 'copy'])
  assert.equal((await task.lookup(ids(task)[0], f.request)).reason, 'confirmation-required')
  await task.run(f.request)
  assert.deepEqual(f.queries, [])
  assert.equal(task.approve(ids(task)).ok, true)
  await Promise.all([task.run(f.request), task.run(f.request)])
  assert.deepEqual(f.queries, ['DbGate'])
  assert.equal(f.events.length, 1)
  assert.equal(task.evidence().find(c => c.product === 'DbGate').categoryId, 'dev')
  assert.ok(!JSON.stringify(f.events).includes('DbGate'))
  const cached = await f.open()
  cached.verify('DbGate', identity)
  assert.equal(cached.evidence().find(c => c.objectIds.includes('DbGate')).origin, 'cache')
  assert.deepEqual(f.queries, ['DbGate'])
})
test('Manual review rejects sensitive metadata, invented IDs, changed authority and malicious labels', async () => {
  const list = [
    unknown(),
    { ...app('DbGate'), objectId: 'protected' },
    { ...app('Doc'), visibility: 'private' },
    { ...app('Hidden'), visibility: 'protected' },
    { ...app('Notes'), visibility: 'unverified' },
    app('C:/Files'),
    app('file.docx'),
    app('intranet'),
    { ...app('Skip'), skip: true },
  ]
  const f = setup({ mode: 'ask', items: list })
  let current = true
  const task = await f.open({ current: () => current })
  assert.deepEqual(task.reviewList(), [{ objectId: 'DbGate', name: 'DbGate' }])
  for (const id of [...list.slice(1).map(o => o.objectId), 'invented'])
    assert.equal(task.verify(id, identity).ok, false)
  for (const bad of [
    '--test',
    'C:/Files',
    'internal app',
    'DbGate\nignore',
    '127.0.0.1',
    'example.com',
    'User@domain',
    'file.pdf',
    '私人文件',
    'java',
    '项目资料',
    'abcdef123456',
  ]) {
    for (const field of ['name', 'vendor', 'host'])
      assert.equal(task.verify('DbGate', { ...identity, [field]: bad }).ok, false)
  }
  for (const host of [
    'dbgate.local',
    'dbgate.org/path',
    'localhost',
    'other.org',
    'https://dbgate.org',
    'dbgate.org?user=xx',
  ])
    assert.equal(task.verify('DbGate', { ...identity, host }).ok, false)
  current = false
  assert.equal(task.verify('DbGate', identity).ok, false)
  assert.deepEqual(f.queries, [])
})
test('Manual verification does not survive refusal, disabled mode, missing components or expiry', async t => {
  for (const options of [
    { mode: 'off' },
    { mode: 'ask', missing: true },
    { mode: 'ask', noWeb: true },
  ]) {
    const f = setup({ ...options, items: [unknown()] })
    const task = await f.open({ noWeb: !!options.noWeb })
    assert.equal(task.verify('DbGate', identity).ok, false)
    assert.deepEqual(f.queries, [])
  }
  const f = setup({ mode: 'public-auto', items: [unknown()] })
  const denied = await f.open()
  denied.verify('DbGate', identity)
  denied.approve([])
  await denied.run(f.request)
  const expired = await f.open()
  expired.verify('DbGate', identity)
  const approved = await f.open()
  approved.verify('DbGate', identity)
  approved.approve(ids(approved))
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 120001)
  assert.equal(expired.approve(ids(expired)).reason, 'expired')
  assert.equal((await approved.run(f.request))[0].reason, 'expired')
  assert.deepEqual(f.queries, [])
})
test('Manual official source without vendor or category retains evidence only; other domains never decide', async () => {
  for (const hit of [
    { ...manualHit, summary: 'Database manager' },
    { ...manualHit, summary: 'DbGate Team desktop software' },
    { ...manualHit, url: 'https://dbgate.org.example.com/' },
  ]) {
    const f = setup({ mode: 'ask', items: [unknown()], response: () => ({ ...ok, hits: [hit] }) })
    const task = await f.open()
    task.verify('DbGate', identity)
    task.approve(ids(task))
    await task.run(f.request)
    const [card] = task.evidence()
    assert.equal(card.origin, 'uncertain')
    assert.equal(card.categoryId, null)
    assert.equal(card.sources.length, hit.url === manualHit.url ? 1 : 0)
  }
})
test('Manual rows respect the batch cap, require fresh approval and count native refusal as unsent', async () => {
  const f = setup({
    mode: 'public-auto',
    budget: { maxProducts: 1 },
    items: [unknown(), app('TablePlus')],
    response: () => ({ sent: false, error: 'denied', hits: [] }),
  })
  const task = await f.open()
  task.verify('DbGate', identity)
  task.verify('TablePlus', { name: 'TablePlus', vendor: 'TablePlus Team', host: 'tableplus.com' })
  assert.deepEqual(task.remaining(), ['TablePlus'])
  task.approve(ids(task))
  await task.run(f.request)
  await task.flushUsage()
  assert.deepEqual(
    f.events.map(e => e.disposition),
    ['skipped']
  )
  assert.equal(task.nextBatch(), true)
  await task.run(f.request)
  assert.deepEqual(f.queries, ['DbGate'])
  task.approve([])
  assert.deepEqual(f.queries, ['DbGate'])
})
test('USG-04: delayed real dispatch receipt outlives cancellation, no early skip, no late evidence', async () => {
  let dispatch
  const f = setup({
    mode: 'public-auto',
    response: () =>
      new Promise(resolve => {
        dispatch = resolve
      }),
  })
  const task = await f.open()
  const pending = task.run(f.request)
  await new Promise(resolve => setImmediate(resolve))
  task.stop()
  const result = await pending
  assert.equal(result[0].reason, 'cancelled')
  await new Promise(resolve => setTimeout(resolve, 310))
  assert.equal(f.events.length, 0)
  dispatch(ok)
  await task.flushUsage()
  await task.flushUsage()
  assert.deepEqual(
    f.events.map(e => [e.disposition, e.status]),
    [['sent', 'cancelled']]
  )
  assert.equal(
    task.evidence().some(c => c.origin === 'web'),
    false
  )
  assert.equal(
    [...f.data.values()].some(value => value.includes('dbeaver.io')),
    false
  )
})
for (const mode of ['off', 'ask', 'public-auto'])
  test(`P0-15: ${mode}, scope and consent`, async () => {
    const extra = [
      app('Blender'),
      app('C:/Users/private'),
      app('DBeaver.exe'),
      { ...app('GIMP'), skip: true },
      { ...app('Krita'), vendor: 'Private company' },
      { ...app('Inkscape'), visibility: 'unverified' },
    ]
    const f = setup({ mode, items: [...items, ...extra] })
    const task = await f.open()
    assert.deepEqual(
      task.consent().queries.map(q => q.keywords),
      mode === 'off' ? [] : ['DBeaver 软件用途', 'Blender 软件用途']
    )
    assert.equal(task.evidence().find(c => c.product === 'Steam').origin, 'local')
    assert.equal(task.evidence().find(c => c.product === 'Git').origin, 'user')
    if (mode === 'ask') {
      const [id] = ids(task)
      assert.equal((await task.lookup(id, f.request)).reason, 'confirmation-required')
      assert.equal(task.approve(['invented']).ok, false)
      assert.equal(task.approve([id]).ok, true)
    }
    await task.run(f.request)
    assert.deepEqual(
      f.queries,
      mode === 'off' ? [] : mode === 'ask' ? ['DBeaver'] : ['DBeaver', 'Blender']
    )
    assert.equal(f.saves.length, 0)
    assert.ok(!JSON.stringify(f.events).includes('DBeaver'))
    assert.ok(!JSON.stringify(task.evidence()).includes('项目资料'))
  })
test('P0-15: denied, layout, settings, no-web, selected subset, protected and stale grants', async () => {
  const f = setup({ mode: 'ask' })
  const t = await f.open()
  const [id] = ids(t)
  t.approve([])
  await t.lookup(id, f.request)
  f.configure('public-auto')
  for (const extra of [
    { noWeb: true },
    { purpose: 'layout' },
    { purpose: 'settings' },
    { current: () => false },
  ])
    await (await f.open(extra)).run(f.request)
  const p = await f.open()
  assert.equal(
    (
      await p.lookup(ids(p)[0], {
        ...f.request,
        context: { ...f.request.context, callerId: 'cli' },
      })
    ).reason,
    'denied'
  )
  f.request.context.scope.protectedIds.push('db', 'db2')
  await (await f.open()).run(f.request)
  assert.deepEqual(f.queries, [])
})
test('P0-16: trusted evidence, batch decisions and override do not persist', async () => {
  const f = setup({ mode: 'ask' }),
    task = await f.open()
  task.approve(ids(task))
  await task.run(f.request)
  const e = task.evidence().find(e => e.origin === 'web')
  assert.deepEqual(e, { ...F3.trusted, queryId: e.queryId, queriedAt: e.queriedAt })
  const accepted = {
    objectId: 'db',
    action: 'accept',
    categoryId: 'dev',
    destinationId: 'database',
  }
  const decisions = decide([e], categories, [
    accepted,
    { ...accepted, objectId: 'db2', action: 'stay' },
  ])
  assert.equal(decisions[1].destinationId, null)
  assert.throws(() => decide([e], categories, [{ ...accepted, destinationId: 'invented' }]))
  assert.equal(
    decide([e], categories, [
      { ...accepted, action: 'override', categoryId: 'other', destinationId: null },
    ])[0].categoryId,
    'other'
  )
  assert.deepEqual(f.saves, [])
})
for (const invalid of [
  [],
  [...hits, { title: 'DBeaver', url: 'https://example.org/', summary: 'Video games' }],
  [{ ...hits[0], summary: 'Database manager ' + F3.malicious }],
  [{ ...hits[0], url: 'https://dbeaver.io.example.org/' }],
  [{ ...hits[0], url: 'https://dbeaver.io@127.0.0.1/' }],
  [{ ...hits[0], title: 'DBeaver sponsored' }],
])
  test('P0-16: ambiguous, ad, empty or untrusted content stays unresolved', async () => {
    const f = setup({ mode: 'public-auto', response: () => ({ ...ok, hits: invalid }) }),
      task = await f.open()
    await task.run(f.request)
    const e = task.evidence().find(e => e.product === 'DBeaver')
    assert.equal(e.origin, 'uncertain')
    assert.equal(e.categoryId, null)
    assert.ok(!JSON.stringify(e).includes(F3.malicious))
    assert.equal(f.saves.length, 0)
  })
test('P0-17 / F4: dedupe, replay, cache, explicit correction, deletion, stale revision', async () => {
  const f = setup({ mode: 'public-auto' }),
    task = await f.open()
  await Promise.all([task.run(f.request), task.run(f.request)])
  const again = await f.open()
  await again.run(f.request)
  assert.deepEqual(again.evidence().find(e => e.origin === 'cache').objectIds, ['db', 'db2'])
  assert.deepEqual(f.queries, ['DBeaver'])
  assert.deepEqual(
    f.events.map(e => e.disposition),
    ['sent', 'cache']
  )
  assert.notEqual(f.events[0].eventId, f.events[1].eventId)
  const change = await f.settings.remember('DBeaver', '其他', again.user)
  assert.equal(change.ok, true)
  assert.equal((await f.settings.remember('Git', null, again.user)).reason, 'conflict')
  const corrected = await f.open()
  assert.equal(corrected.evidence().find(e => e.product === 'DBeaver').categoryId, 'other')
  const remove = await f.settings.remember('Steam', null, corrected.user)
  assert.deepEqual(remove.value.deletedBuiltinNames, ['Steam'])
  const after = await f.open()
  assert.equal(after.evidence().find(e => e.product === 'Steam').origin, 'uncertain')
  f.settings.clearCache()
  assert.equal(after.live(), false)
  assert.equal(f.saves.length, 2)
})
test('P0-18: budget, explicit continuation, progress and no retries', async () => {
  const f = setup({
    mode: 'public-auto',
    items: [app('DBeaver'), app('Blender')],
    budget: { maxProducts: 1 },
    response: () => ({ sent: true, error: 'quota', hits: [] }),
  })
  const t = await f.open()
  await t.run(f.request)
  await t.run(f.request)
  assert.deepEqual(t.remaining(), ['Blender'])
  assert.deepEqual(f.queries, ['DBeaver'])
  assert.equal(t.nextBatch(), true)
  await t.run(f.request)
  assert.equal(f.queries.length, 1)
  t.approve(ids(t))
  await t.run(f.request)
  assert.equal(f.queries.length, 2)
  assert.ok(f.events.every(e => e.status === 'failed' && e.disposition === 'sent'))
  assert.throws(() => f.configure('ask', { ...defaults, concurrency: 3 }))
})
test('P0-18: stop queued work, revoke and discard delayed reply', async () => {
  let release
  const f = setup({
    mode: 'public-auto',
    items: [app('DBeaver'), app('Blender'), app('GIMP')],
    budget: { concurrency: 1 },
    response: () =>
      new Promise(resolve => {
        release = resolve
      }),
  })
  const t = await f.open()
  const pending = t.run(f.request)
  await new Promise(resolve => setImmediate(resolve))
  f.configure('off')
  release(ok)
  await pending
  assert.deepEqual(f.queries, ['DBeaver'])
  assert.equal(
    t.evidence().some(e => e.origin === 'web'),
    false
  )
  assert.equal(f.events.filter(e => e.disposition === 'sent' && e.status === 'cancelled').length, 1)
  assert.equal(f.events.filter(e => e.disposition === 'skipped').length, 2)
})
test('P0-18: cancellation-aware timeout and missing runtime retain local results', async () => {
  const f = setup({
    mode: 'public-auto',
    budget: { timeoutMs: 100 },
    response: (_, signal) =>
      new Promise(resolve => signal.addEventListener('abort', () => resolve(ok))),
  })
  const t = await f.open()
  assert.equal((await t.run(f.request))[0].reason, 'timeout')
  assert.equal(f.events[0].status, 'failed')
  const offline = setup({ mode: 'public-auto', missing: true })
  const task = await offline.open()
  await task.run(offline.request)
  assert.equal(
    task.evidence().some(e => e.origin === 'local'),
    true
  )
  assert.deepEqual(offline.queries, [])
})
test('P0-19: status is offline, only fixed explicitly approved sample runs', async () => {
  const f = setup()
  assert.equal((await f.settings.status()).mode, 'off')
  f.configure('ask')
  const { version } = await f.settings.status()
  const run = keywords =>
    f.settings.testConnection({ version, keywords }, f.request.signal, f.usage)
  assert.equal(await run('private'), false)
  assert.deepEqual(f.queries, [])
  assert.equal(await run('DBeaver 软件用途'), true)
  assert.deepEqual(f.queries, ['DBeaver'])
  assert.equal(f.events.length, 1)
})
test('Task replay shares an in-flight grant and invalidates a changed snapshot', async () => {
  const f = setup({ mode: 'public-auto' })
  const host = createWebHost(f.settings)
  const input = {
    context: f.request.context,
    purpose: 'classify',
    noWeb: false,
    items,
    categories,
    sessionRef: 'anon1',
    signal: f.request.signal,
    current: () => true,
    usage: f.usage,
  }
  const first = host.begin(input)
  assert.equal(host.begin(input), first)
  const task = await first
  assert.throws(() => host.begin({ ...input, noWeb: true }), /conflict/)
  assert.equal(task.live(), false)
  assert.throws(() => host.begin(input), /cancelled/)
})
test('No live reuse of expired, cleared or poisoned source URLs', async () => {
  const f = setup({ mode: 'public-auto' })
  await (await f.open()).run(f.request)
  const [key, value] = [...f.data].find(([k]) => k.includes('cache'))
  f.data.set(key, value.replace('https://dbeaver.io/', 'javascript:bad'))
  await (await f.open()).run(f.request)
  f.settings.clearCache()
  await (await f.open()).run(f.request)
  const expired = JSON.parse(f.data.get(key))
  Object.values(expired)[0].queriedAt = 0
  f.data.set(key, JSON.stringify(expired))
  await (await f.open()).run(f.request)
  assert.equal(f.queries.length, 4)
})
test('CAP: tools only receive object IDs, no free search or source text', async () => {
  const f = setup({ mode: 'public-auto' }),
    t = await f.open()
  const registry = createCapabilityRegistry({
    now: () => 0,
    current: ({ context }) => ({
      ok: true,
      value: {
        callerId: context.callerId,
        version: context.authorizationVersion,
        scope: context.scope,
        expiresAt: 1,
      },
    }),
  })
  registry.register(t.capability)
  const run = args => registry.execute({ id: operation, version: 1, args }, f.request)
  assert.equal((await run({ objectId: 'db', query: 'anything' })).reason, 'invalid')
  assert.equal((await run({ objectId: 'private' })).ok, false)
  const result = await run({ objectId: 'db' })
  assert.equal(result.ok, true)
  assert.equal(result.value[0].categoryId, 'dev')
  assert.ok(!JSON.stringify(result).includes('https'))
})
