import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { createMeter } from '../../components/ai/runtime/events.ts'
import { F4 } from '../../components/ai/contracts/tests/fixtures.ts'
import { sessionUsage } from '../../components/ai/agentContext.ts'
import { createUsagePort, usageRange, usageSessionRef } from './index.ts'

const start = F4.events[0].startedAt
const tomorrow = start + 120000
const value = result => {
  assert.equal(result.ok, true, result.reason)
  return result.value
}
const storage = ['desktopgo', 'ai', 'usage', 'v1'].join('.')

// Real temporary SQLite file, controlled IPC + Web Locks substitutes. No user DB or network.
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'desktopgo-meter-'))
  const path = join(dir, 'usage.db')
  let db = new DatabaseSync(path)
  db.exec(`CREATE TABLE kv_store(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO kv_store VALUES ('layout','layout-original'),('settings','settings-original'),('sessions','chat-original')`)
  const get = key => db.prepare('SELECT value FROM kv_store WHERE key=?').get(key)?.value ?? null
  let chain = Promise.resolve()
  const prior = Object.getOwnPropertyDescriptor(navigator, 'locks')
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request(name, fn) {
        assert.equal(name, storage)
        const result = chain.then(fn)
        chain = result.catch(() => {})
        return result
      },
    },
  })
  globalThis.window = { crypto }
  mockIPC((cmd, args) => {
    assert.equal(args.key, storage)
    const raw = get(args.key)
    if (cmd === 'get_layout_payload') return raw
    assert.equal(cmd, 'set_layout_payload')
    assert.equal(args.expectedRevision, JSON.parse(raw)?.revision ?? 0)
    db.prepare('INSERT OR REPLACE INTO kv_store VALUES(?,?)').run(args.key, args.payload)
  })
  t.after(() => {
    clearMocks()
    delete globalThis.window
    if (prior) Object.defineProperty(navigator, 'locks', prior)
    else delete navigator.locks
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  let time = start
  const open = (prices = []) => createUsagePort({ now: () => time, prices })
  return {
    get,
    open,
    setTime(ms) {
      time = ms
    },
    restart() {
      db.close()
      db = new DatabaseSync(path)
      return open()
    },
    corrupt() {
      db.prepare('UPDATE kv_store SET value=? WHERE key=?').run('{', storage)
    },
  }
}

async function send(port, events) {
  const results = await Promise.all(events.map(port.record))
  results.forEach(value)
}

test('P0-21: F4 simultaneous event replay, full report, restart and session navigation', async t => {
  const db = setup(t)
  const a = db.open(),
    b = db.open()
  assert.equal(value(await a.load()).hasRecords, false)
  await Promise.all([send(a, F4.events), send(b, [F4.duplicate, F4.archive, ...F4.events])])
  const restored = db.restart()
  const report = value(await restored.load())
  assert.deepEqual(report.totals, F4.expected)
  assert.equal(report.details.length, 1)
  assert.deepEqual(report.details[0].totals, F4.expected)
  assert.equal(report.details[0].sessionRef, await usageSessionRef('anon1'))
  for (const filter of [
    { sessionRef: 'anon1' },
    { sessionRef: report.details[0].sessionRef },
    { taskType: 'organize' },
    { model: 'm1' },
    { provider: 'fixture' },
  ]) {
    assert.deepEqual(value(await restored.load(filter)).totals, F4.expected)
  }
  const noMatch = value(await restored.load({ model: 'none' }))
  assert.equal(noMatch.hasRecords, true)
  assert.equal(noMatch.details.length, 0)
  assert.equal(noMatch.totals.sessions, 0)
})

test('P0-20/22: partial cancellations, failures, local days, no duplicate input cache, search distinct from tools', async t => {
  const db = setup(t),
    port = db.open()
  await send(port, [
    ...F4.events,
    ...F4.extra,
    { ...F4.events[4], queryId: 'failed', status: 'failed' },
    { ...F4.events[4], queryId: 'skip', disposition: 'skipped' },
  ])
  const report = value(await port.load({}))
  const { requests, totalTokens, incomplete, searchFailures, skipped, searches } = report.totals
  assert.deepEqual({ requests, totalTokens, incomplete }, F4.extended)
  assert.deepEqual([searchFailures, skipped, searches], [1, 1, 2])
  assert.ok(report.details.some(d => d.status === 'failed'))
  assert.deepEqual(report.missing, {
    inputTokens: 1,
    outputTokens: 2,
    cachedTokens: 2,
    cacheWriteTokens: 2,
  })
  assert.deepEqual(
    report.groups.filter(g => g.by === 'day').map(g => [g.key, g.totals.totalTokens]),
    [
      ['2026-01-01', 1200],
      ['2026-01-02', 5],
    ]
  )
  assert.equal(value(await port.load({ model: 'm2' })).totals.incomplete, 1)
  assert.equal(value(await port.load({ from: '2026-01-02', model: 'm1' })).totals.totalTokens, 5)
  assert.equal(value(await port.load({ sessionRef: 'anon1' })).totals.totalTokens, 1205)
  assert.deepEqual(usageRange('7d', tomorrow), { from: '2025-12-27', to: '2026-01-02' })
  assert.deepEqual(usageRange('month', tomorrow), { from: '2026-01-01', to: '2026-01-02' })
  assert.deepEqual(usageRange('30d', tomorrow), { from: '2025-12-04', to: '2026-01-02' })
  assert.equal((await port.load({ from: '2026-02-30' })).reason, 'invalid')
  assert.equal((await port.load({ from: '2026-02-01', to: '2026-01-01' })).reason, 'invalid')
})

test('W01 createMeter: retries, follow-up, tool and delayed progress cannot overwrite final counters', async t => {
  const db = setup(t),
    port = db.open()
  const meter = createMeter(
    { onUsage: port.record },
    'private-task',
    'private-session',
    'fixture',
    'm1'
  )
  meter.start()
  meter.sent('retry')({ inputTokens: 10 })
  meter.sent('success')({ inputTokens: 20, outputTokens: 1 })
  meter.observe(
    { type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } },
    '',
    false
  )
  meter.observe({ type: 'tool_execution_start' }, 'layout.read', false)
  meter.observe({ type: 'tool_execution_end' }, 'layout.read', false)
  meter.startFollowUp()
  meter.sent('cancelled')({ outputTokens: 3 })
  await meter.finish('cancelled')
  const report = value(await port.load({}))
  assert.equal(report.totals.totalTokens, 34)
  assert.equal(report.totals.requests, 3)
  assert.equal(report.totals.tasks, 2)
  assert.deepEqual(report.totals.tools, { 'layout.read': 1 })
  assert.equal(report.details.find(d => d.taskType === 'follow-up').status, 'cancelled')
  assert.doesNotMatch(db.get(storage), /private-task|private-session/)
  const partial = F4.extra[0]
  await send(port, [partial])
  await send(port, [
    { ...partial, status: 'running', reported: { inputTokens: 1, outputTokens: 9 }, missing: [] },
  ])
  assert.equal(value(await port.load({ taskType: 'organize' })).totals.totalTokens, 14)
  assert.equal(value(await port.load({ taskType: 'organize' })).details[0].status, 'cancelled')
})

test('P0-23: history matches /usage, anonymous rollup survives deletion, confirmation scopes and replay suppression persist', async t => {
  const db = setup(t),
    port = db.open()
  const turn = {
    id: 'hidden-message',
    role: 'assistant',
    content: 'private-content',
    status: 'success',
    createdAt: start,
    usage: {
      model: 'fixture',
      requests: 2,
      totalTokens: 720,
      ...F4.events[1].reported,
      contextTokens: 40000,
    },
  }
  const session = {
    id: 'hidden-session',
    messages: [{ ...turn, id: 'new', createdAt: tomorrow }],
    archivedMessages: [turn],
    archivedTokens: 750,
  }
  const oldTotal = sessionUsage(session)
  assert.equal(value(await port.importHistory(async () => [session])).imported, 3)
  session.archivedMessages.push(...session.messages)
  session.messages = []
  assert.equal(value(await port.importHistory(async () => [session])).imported, 0)
  const restored = db.restart()
  assert.equal(value(await restored.importHistory(async () => [])).imported, 0)
  const report = value(await restored.load({}))
  assert.equal(report.totals.totalTokens, oldTotal.totalTokens)
  assert.equal(report.totals.requests, oldTotal.requests)
  assert.equal(report.unknownDate, true)
  assert.equal(report.groups.find(g => g.by === 'day' && g.key === null).totals.totalTokens, 30)
  assert.doesNotMatch(db.get(storage), /hidden|private-content|contextTokens/)
  await send(restored, [...F4.events, ...F4.extra])
  const range = F4.clearReplay.range
  const ref = async () => value(await restored.prepareClear(range)).approvalRef
  assert.equal((await restored.clear({}, await ref())).reason, 'confirmation-required')
  const expired = await ref()
  db.setTime(tomorrow)
  assert.equal((await restored.clear(range, expired)).reason, 'expired')
  const stale = await ref()
  value(await db.open().setBudget({ tokens: 2 }))
  assert.equal((await restored.clear(range, stale)).reason, 'conflict')
  const cancelled = await ref()
  restored.cancelClear()
  assert.equal((await restored.clear(range, cancelled)).reason, 'confirmation-required')
  const accepted = await ref()
  assert.equal(value(await restored.clear(range, accepted)).removed, 8)
  assert.equal((await restored.clear(range, accepted)).reason, 'confirmation-required')
  const after = db.restart()
  await send(after, [...F4.clearReplay.replay, F4.archive])
  assert.equal(value(await after.importHistory(async () => [session])).imported, 0)
  assert.equal(value(await after.load(range)).totals.totalTokens, 0)
  assert.equal(value(await after.load({})).totals.totalTokens, 755)
  const all = value(await after.prepareClear({}))
  value(await after.clear({}, all.approvalRef))
  const empty = db.restart()
  await send(empty, [...F4.events, ...F4.extra])
  assert.equal(value(await empty.load({})).hasRecords, false)
  assert.deepEqual(value(await empty.getBudget()), { tokens: 2 })
  assert.deepEqual(['layout', 'settings', 'sessions'].map(db.get), [
    'layout-original',
    'settings-original',
    'chat-original',
  ])
  await send(empty, [{ ...F4.events[1], requestId: 'new-after-clear' }])
  assert.equal(value(await empty.load({})).totals.requests, 1)
})

test('P0-22: verified price windows, input/cache split, separate currencies and once-per-month notifications', async t => {
  const db = setup(t)
  const shared = {
    provider: 'fixture',
    validFrom: start,
    validUntil: tomorrow + 1,
    source: 'test-rate',
  }
  const prices = [
    {
      ...shared,
      kind: 'model',
      model: 'm1',
      currency: 'USD',
      perMillion: { inputTokens: 1, outputTokens: 2, cachedTokens: 3, cacheWriteTokens: 4 },
    },
    { ...shared, kind: 'search', currency: 'CNY', perRequest: 1 },
  ]
  const port = db.open(prices)
  value(await port.setBudget({ tokens: 1200, cost: { currency: 'USD', amount: 0.002 } }))
  await send(port, [...F4.events, ...F4.extra])
  db.setTime(tomorrow)
  const report = value(await port.load({}))
  assert.deepEqual(
    report.totals.costs.map(c => [c.kind, c.currency, c.estimate, c.covered, c.total]).sort(),
    [
      ['model', 'USD', 0.0023, 2, 2],
      ['model', null, null, 0, 2],
      ['search', 'CNY', 1, 1, 1],
    ].sort()
  )
  assert.deepEqual(
    value(await port.takeReminders()).map(a => a.kind),
    ['tokens', 'cost']
  )
  assert.deepEqual(value(await db.open(prices).takeReminders()), [])
  assert.equal((await port.setBudget({ tokens: -1 })).reason, 'invalid')
  assert.equal((await port.setBudget({ cost: { currency: 'USD', amount: NaN } })).reason, 'invalid')
  const feb = new Date(2026, 1, 1).getTime()
  db.setTime(feb)
  await send(port, [
    {
      ...F4.events[1],
      requestId: 'feb',
      startedAt: feb,
      occurredAt: feb,
      reported: { inputTokens: 1201 },
    },
  ])
  assert.equal(value(await port.load()).totals.costs[0].estimate, null)
  assert.deepEqual(
    value(await port.takeReminders()).map(a => a.kind),
    ['tokens']
  )
})

test('W01/W06: task ownership survives late delivery and midnight; Exa and model costs stay separate', async t => {
  const db = setup(t)
  const prices = [
    {
      kind: 'search',
      provider: 'exa',
      currency: 'USD',
      source: 'fixture',
      validFrom: start,
      validUntil: tomorrow + 1,
      perRequest: 0.03,
    },
    {
      kind: 'model',
      provider: 'openai',
      model: 'm1',
      currency: 'USD',
      source: 'fixture',
      validFrom: start,
      validUntil: tomorrow + 1,
      perMillion: { inputTokens: 1, outputTokens: 1, cachedTokens: 1, cacheWriteTokens: 1 },
    },
  ]
  const port = db.open(prices)
  const report = async filter => value(await port.load(filter))
  const task = { ...F4.events[0], taskType: 'layout', occurredAt: tomorrow + 100 }
  const model = { ...F4.events[1], taskType: 'layout', provider: 'openai' }
  const tool = { ...F4.events[3], taskType: 'layout', occurredAt: tomorrow }
  const search = {
    ...F4.events[4],
    taskType: 'organize',
    provider: 'Exa (api.exa.ai)',
    startedAt: tomorrow,
    occurredAt: tomorrow,
  }
  const secondDay = { from: '2026-01-02', to: '2026-01-02' }
  await send(port, [search])
  assert.equal((await report({ taskType: 'organize' })).totals.searches, 1)
  await send(port, [tool, model])
  const fallback = await report({ ...secondDay, taskType: 'layout' })
  assert.equal(fallback.totals.searches, 1)
  assert.equal(fallback.details[0].taskType, 'layout')
  await send(port, [task, search, { ...task, status: 'running', occurredAt: start }])
  const all = await report({})
  assert.deepEqual(
    all.groups
      .filter(g => g.by === 'taskType')
      .map(g => [g.key, g.totals.tasks, g.totals.searches]),
    [['layout', 1, 1]]
  )
  assert.equal(all.details.length, 1)
  assert.equal(all.details[0].durationMs, task.occurredAt - start)
  assert.equal((await report({ taskType: 'organize' })).totals.searches, 0)
  const layout = await report({ ...secondDay, taskType: 'layout', provider: 'exa', model: 'm1' })
  assert.equal(layout.details[0].taskType, 'layout')
  assert.equal(layout.totals.requests, 0)
  assert.equal(layout.totals.searches, 1)
  assert.deepEqual(
    layout.totals.costs.map(c => [c.kind, c.estimate]),
    [['search', 0.03]]
  )
  const chat = await report({ provider: 'openai' })
  assert.equal(chat.totals.searches, 0)
  assert.deepEqual(
    chat.totals.costs.map(c => [c.kind, c.estimate]),
    [['model', 0.00072]]
  )
  assert.doesNotMatch(db.get(storage), /api\.exa\.ai/)
})

test('W06: authoritative task overrides search-only purpose; standalone connection tests retain their IDs', async t => {
  const db = setup(t),
    port = db.open()
  const search = { ...F4.events[4], provider: 'Exa (api.exa.ai)', toolCallId: null }
  const connection = {
    ...search,
    taskType: 'connection-test',
    taskId: 'test',
    queryId: 'test',
    sessionRef: 'test',
    eventId: 'test',
  }
  await send(port, [connection, search])
  await send(port, [{ ...F4.events[0], taskType: 'layout' }])
  const restored = db.restart()
  const layout = value(await restored.load({ taskType: 'layout' }))
  assert.equal(layout.totals.searches, 1)
  assert.equal(layout.details[0].taskType, 'layout')
  const result = value(await restored.load({ taskType: 'connection-test', provider: 'exa' }))
  assert.equal(result.details[0].taskType, 'connection-test')
  assert.equal(result.totals.tasks, 1)
  assert.equal(result.totals.requests, 0)
  assert.equal(result.totals.searches, 1)
  for (const provider of [
    'Exa (private.example)',
    'private.example',
    'https://private.example',
    'private prompt',
  ]) {
    await send(port, [{ ...connection, provider, queryId: provider }])
  }
  assert.equal(value(await port.load({ provider: 'unknown' })).totals.searches, 4)
  assert.equal(value(await port.load({ provider: 'exa' })).totals.searches, 2)
  assert.doesNotMatch(db.get(storage), /private/)
})

test('P0-23: strict projection, invalid events, corrupt ledger fails closed', async t => {
  const db = setup(t),
    port = db.open()
  const event = {
    ...F4.events[1],
    provider: 'https://private',
    model: 'C:\\private',
    sessionRef: 'private-session',
    taskId: 'private-task',
    requestId: 'private-request',
    eventId: 'private-event',
    content: 'private',
    reported: { ...F4.events[1].reported, keyword: 'private' },
  }
  await send(port, [
    event,
    { ...F4.events[4], queryId: 'private-query', keywords: 'private', apiKey: 'private' },
  ])
  assert.doesNotMatch(db.get(storage), /private/)
  assert.equal((await port.record({ ...event, taskType: 'private prompt' })).reason, 'invalid')
  assert.equal((await port.record({ ...event, startedAt: NaN })).reason, 'invalid')
  assert.equal((await port.record({ ...event, taskId: 'other' })).reason, 'conflict')
  assert.equal((await port.prepareClear({ model: 'm1' })).reason, 'invalid')
  db.corrupt()
  assert.equal((await port.load()).reason, 'unavailable')
  assert.equal((await port.record(event)).reason, 'unavailable')
  assert.equal(db.get(storage), '{')
})
