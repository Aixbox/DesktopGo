import test from 'node:test'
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
      return [{ name: 'Steam', category: '游戏' }]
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
    async search(product, budget, signal) {
      queries.push(product)
      return options.response ? options.response(product, signal, budget) : ok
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
