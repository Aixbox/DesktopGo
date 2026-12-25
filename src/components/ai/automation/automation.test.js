import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'
import { readLayoutStrict, writePersistedLayout } from '../../icon-grid/services/layoutStore.ts'
import { active, day, defaults, empty, grant, tick, valid } from './schedule.ts'
import { plan, snapshot } from './planner.ts'
import { execute, status, undo } from './execution.ts'
import { advise as requestAdvice, purposeOf } from './advice.ts'
import { loadAiOrganizeSessions } from '../../../lib/aiOrganizeSessions.ts'
import { usageAccess, UsageInitializationError } from '../../settings/aiUsage/ready.ts'
const feedback = {
  messages: [],
  info: text => feedback.messages.push(['info', text]),
  error: text => feedback.messages.push(['error', text]),
}
const advise = (...args) => requestAdvice(...args, feedback)
const usageKey = ['desktopgo', 'ai', 'usage', 'v1'].join('.')
import { managerData } from './inventory.ts'
import { createWebSettings, defaults as limits } from '../web/settings.ts'
import {
  authorize,
  dryRun,
  clear,
  observe,
  pause,
  poll,
  read,
  resume,
  revoke,
  undoEntry,
} from './controller.ts'

const options = { ...defaults, group: true, groups: ['inbox', 'dev'], days: 30 }
const signal = () => new AbortController().signal
function harness() {
  let now = 1000,
    state = empty(),
    ids = ['old']
  const calls = []
  const p = {
    now: () => now,
    read: () => structuredClone(state),
    save: s => {
      state = structuredClone(s)
    },
    inventory: async () => ({ added: ids, baseline: [] }),
    run: async trigger => {
      calls.push(trigger)
      return 'applied'
    },
    status: async () => 'applied',
  }
  return {
    p,
    calls,
    step: async () => tick(p, signal()),
    enable: o => {
      state = grant(state, o, ids, now)
    },
    advance: n => {
      now += n
    },
    add: id => ids.push(id),
  }
}
test('default off, explicit scope, expiry, once per ID including restart and self-events', async () => {
  const h = harness()
  assert.equal(valid(defaults), false)
  assert.equal(valid({ ...options, web: true }), false)
  assert.equal(valid({ ...options, groups: ['c:/private'] }), false)
  await h.step()
  assert.equal(h.calls.length, 0)
  h.enable(options)
  await h.step()
  h.add('new')
  await h.step()
  await h.step()
  assert.deepEqual(
    h.calls.map(t => t.added),
    [['new']]
  )
  const state = h.p.read()
  state.grant.paused = true
  h.p.save(state)
  h.add('paused')
  await h.step()
  assert.equal(h.calls.length, 1)
  h.enable(options)
  h.advance(30 * day)
  h.add('late')
  await h.step()
  assert.equal(h.calls.length, 1)
  assert.equal(active(h.p.read().grant, h.p.now()), false)
})
test('missed weekly triggers coalesce; late cancellation and interrupted fence never replay writes', async () => {
  const h = harness()
  h.enable({ ...options, group: false, remind: true })
  h.advance(15 * day)
  await h.step()
  await h.step()
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].weekly, true)
  h.advance(7 * day)
  h.p.run = async (t, e, save) => {
    e.ref = { planId: 'test', revision: 1 }
    save()
    throw Error('lost')
  }
  assert.equal((await h.step()).outcome, 'manual')
  await h.step()
  assert.equal(h.p.read().history[0].outcome, 'applied')
  h.enable(options)
  const c = new AbortController()
  h.p.inventory = async () => {
    c.abort()
    return ['delayed']
  }
  assert.equal(await tick(h.p, c.signal), undefined)
})
const icons = ['zulu', 'alpha', 'new'].map(id => ({
  id,
  name: id,
  path: `C:/private/${id}.exe`,
  target_path: `C:/private/${id}.exe`,
  launch_arguments: '',
  working_directory: '',
  hidden: false,
  item_type: 'executable',
}))
async function fixture(t) {
  globalThis.window = Object.assign(new EventTarget(), {
    crypto: globalThis.crypto,
    innerWidth: 800,
    innerHeight: 500,
  })
  const rows = structuredClone(icons)
  const builtins = rows.map(i => ({ name: i.name, category: 'Development' }))
  setLayoutHistoryPaused(true)
  const db = new Map(),
    policy = { revision: 1, entries: [] },
    invalid = []
  t.after(() => {
    clearMocks()
    delete globalThis.window
    setLayoutHistoryPaused(false)
  })
  const commands = [],
    probes = []
  const meter = { events: [], historyKey: null, writeError: false, readError: false }
  feedback.messages = []
  const model = {
    provider: 'openai',
    compatibleProtocol: 'chat-completions',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'fake-for-tests',
  }
  mockIPC((name, { key, payload, expectedRevision, auditIds, scope, channel, request } = {}) => {
    commands.push(name)
    if (name === 'get_layout_payload' && meter.capture) meter.historyKey = key
    if (name === 'get_layout_payload' && key === meter.historyKey && !meter.capture) {
      meter.events.push('history')
      if (meter.readError) throw Error('synthetic history read failure')
      if (meter.wait) return meter.wait().then(() => db.get(key))
    }
    if (key === usageKey && name === 'set_layout_payload') {
      const rows = Object.values(JSON.parse(payload).rows)
      meter.events.push(rows.every(row => row.kind === 'history') ? 'import' : 'live')
      if (meter.writeError) throw Error('synthetic usage write failure')
    }
    if (name === 'get_layout_payload') return db.get(key) ?? null
    assert.notEqual(name, 'get_icons')
    if (name === 'automation_icons') {
      if (scope.kind === 'baseline') return rows.map(i => i.id)
      assert.equal(scope.kind, 'members')
      probes.push(scope.ids)
      return rows
        .filter(i => scope.ids.includes(i.id) && !i.hidden)
        .map(i => ({
          id: i.id,
          name: i.name,
          application: i.item_type === 'executable',
          revision: i.id,
        }))
    }
    if (name === 'plugin:store|load') return 1
    if (name === 'plugin:store|get') return [structuredClone(model), true]
    if (name === 'pi_stream') {
      meter.events.push('model')
      assert.equal(request.body.includes('private'), false)
      assert.equal(request.body.includes('Blender'), true)
      channel.onmessage({ kind: 'head', status: 200, mime: 'text/event-stream' })
      const encoder = new TextEncoder()
      for (const choice of [
        { delta: { role: 'assistant', content: 'development' }, finish_reason: null },
        { delta: {}, finish_reason: 'stop' },
      ]) {
        const packet = JSON.stringify({
          id: 'synthetic',
          model: model.model,
          choices: [{ index: 0, ...choice }],
        })
        channel.onmessage({ kind: 'data', bytes: encoder.encode(`data: ${packet}\n\n`) })
      }
      channel.onmessage({ kind: 'data', bytes: encoder.encode('data: [DONE]\n\n') })
      channel.onmessage({ kind: 'end' })
      return
    }
    if (name === 'ai_web_status') return { verified: true, keyConfigured: true }
    if (name === 'ai_web_search') {
      meter.events.push('web')
      if (meter.search) return meter.search()
      return { sent: true, hits: [] }
    }
    if (name === 'ai_web_cancel') return
    if (auditIds) probes.push(auditIds)
    if (name === 'ai_memory') return structuredClone(policy)
    if (name === 'get_builtin_icon_categories') return { entries: builtins }
    if (name === 'get_icon_manager_items') return rows.filter(i => auditIds.includes(i.id))
    if (name === 'scan_invalid_icons') return invalid
    assert.equal(name, 'set_layout_payload')
    assert.equal(expectedRevision, JSON.parse(db.get(key) ?? '{}').revision ?? 0)
    db.set(key, payload)
  })
  const layout = {
    items: icons.map(({ id }) => ({ type: 'icon', key: id })),
    slots: null,
    dockKeys: [],
    columns: 5,
    pageSize: 15,
    geometryKey: crypto.randomUUID(),
    scrollGroupItemsExplicit: true,
    scrollGroups: [
      { id: 'inbox', name: 'Home', icon: 'grid', itemIds: ['new'] },
      { id: 'dev', name: 'Development', icon: 'grid', itemIds: ['zulu', 'alpha'] },
    ],
  }
  await writePersistedLayout(layout, 'scroll', 0, false)
  commands.length = 0
  const trigger = {
    grant: grant(empty(), options, [], Date.now()).grant,
    added: ['new'],
    weekly: false,
  }
  const s = await snapshot(options.groups, signal())
  commands.length = 0
  probes.length = 0
  return { commands, s, trigger, policy, invalid, rows, probes, model, meter, db }
}
test('W03 dry-run: local user first, uncertainty and protection stay put, out-of-scope is advisory only', async t => {
  const { s, trigger, commands } = await fixture(t)
  const first = plan(s, trigger)
  assert.deepEqual(first.change.preview.draft.scrollGroups[1].itemIds, ['zulu', 'alpha', 'new'])
  assert.deepEqual(s.layout.scrollGroups[0].itemIds, ['new'])
  assert.equal(JSON.stringify(first.report).includes('private'), false)
  s.catalog.user.entries.push({ name: 'new', category: 'Home' })
  assert.equal(plan(s, trigger).change, undefined)
  s.catalog.user.entries = []
  trigger.grant.suggest = true
  trigger.grant.groups = ['inbox']
  assert.equal(plan(s, trigger).report.moves[0].suggested, true)
  s.catalog.user.deletedBuiltinNames = ['new']
  assert.equal(plan(s, trigger).change, undefined)
  s.catalog.user.deletedBuiltinNames = []
  s.catalog.builtins = []
  assert.deepEqual(plan(s, trigger).report.unknown, ['new'])
  s.policy.entries.push({ topic: 'layout', choice: 'protect' })
  assert.equal(plan(s, trigger).blocked, true)
  assert.equal(commands.includes('set_layout_payload'), false)
})
test('W02 real CAS submit, restart status and confirmed undo for move plus weekly sort', async t => {
  const { s, trigger } = await fixture(t)
  trigger.weekly = true
  trigger.grant.sort = true
  const { change, report } = plan(s, trigger)
  let ref
  const result = await execute(
    change,
    trigger,
    signal(),
    () => true,
    r => {
      ref = r
    }
  )
  assert.deepEqual(change.preview.original, s.layout)
  assert.equal(result, 'applied')
  assert.equal(await status(ref), 'applied')
  assert.deepEqual((await readLayoutStrict('scroll')).scrollGroups[1].itemIds, [
    'alpha',
    'new',
    'zulu',
  ])
  assert.equal(await undo({ ...report, ref }, signal(), () => false), 'cancelled')
  assert.equal(await undo({ ...report, ref }, signal(), () => true), 'undone')
  assert.deepEqual((await readLayoutStrict('scroll')).scrollGroups, s.layout.scrollGroups)
})
test('recheck protected baseline, revocation and invalid vs unresolved notifications', async t => {
  const { s, trigger, policy, invalid } = await fixture(t)
  const { change } = plan(s, trigger)
  assert.equal(
    await execute(
      change,
      trigger,
      signal(),
      () => false,
      () => assert.fail()
    ),
    'cancelled'
  )
  policy.revision++
  assert.equal(
    await execute(
      change,
      trigger,
      signal(),
      () => true,
      () => {}
    ),
    'conflict'
  )
  invalid.push(
    { id: 'new', reason: 'target_missing', hidden: false },
    { id: 'zulu', reason: 'target_unresolved', hidden: false }
  )
  const after = await snapshot(options.groups, signal())
  trigger.weekly = true
  trigger.grant.remind = true
  const planned = plan(after, trigger)
  assert.deepEqual(planned.report.invalid, ['new'])
  assert.equal(planned.change, undefined)
  assert.deepEqual((await readLayoutStrict('scroll')).scrollGroups, s.layout.scrollGroups)
})
test('advice rejects unapproved channels and executable instructions before any outbound call', async t => {
  const { commands, trigger } = await fixture(t)
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key =>
        key.endsWith('.v1') ? JSON.stringify({ ...empty(), grant: trigger.grant }) : null,
    },
  })
  t.after(() => delete globalThis.localStorage)
  const before = commands.length
  for (const channel of ['web', 'model'])
    await assert.rejects(
      advise('new', channel, signal(), () => assert.fail(), false),
      /denied/
    )
  assert.equal(commands.length, before)
  assert.equal(purposeOf('games; run shell'), undefined)
  assert.equal(purposeOf('games'), 'games')
})
function browser(t) {
  const store = new Map(),
    locked = new Set()
  let writes = Promise.resolve()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  })
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request: async (k, ...args) => {
        const fn = args.at(-1)
        if (k === usageKey) {
          const result = writes.then(() => fn({ name: k }))
          writes = result.catch(() => {})
          return result
        }
        if (locked.has(k)) return fn(null)
        locked.add(k)
        try {
          return await fn({ name: k })
        } finally {
          locked.delete(k)
        }
      },
    },
  })
  t.after(() => {
    delete globalThis.localStorage
    delete globalThis.navigator.locks
  })
  return store
}
test('production controller serializes two hosts, stops on pause across reload and clears undo on request', async t => {
  const { rows, commands } = await fixture(t)
  const storage = browser(t),
    events = []
  const off = observe(k => events.push(k))
  await poll(signal())
  assert.equal(storage.size, 0)
  const next = rows.pop()
  await authorize(options, signal())
  rows.push(next)
  const runs = await Promise.all([poll(signal()), poll(signal())])
  assert.equal(runs.filter(Boolean).length, 1)
  const entry = read().history[0]
  assert.equal(entry.outcome, 'applied')
  assert.equal(events.filter(k => k === 'refresh').length, 1)
  assert.equal(await poll(signal()), undefined)
  assert.ok(!JSON.stringify([...storage]).includes('private'))
  pause()
  assert.equal(read().grant.paused, true)
  const count = commands.length
  await poll(signal())
  assert.equal(commands.length, count)
  await resume(signal())
  assert.equal(read().grant.paused, false)
  await revoke()
  assert.equal(read().grant, undefined)
  await undoEntry(entry, signal(), () => true)
  assert.equal(read().history[0].outcome, 'undone')
  await clear(read(), signal(), async () => true)
  assert.deepEqual(read(), empty())
  off()
})
test('review shows only the catalog query and rejects a late approval after pause', async t => {
  const { rows, commands } = await fixture(t)
  browser(t)
  const next = rows.pop()
  await authorize({ ...options, suggest: true, web: true }, signal())
  rows.push({ ...next, name: 'Blender' })
  await poll(signal())
  assert.deepEqual(read().history[0].unknown, ['new'])
  createWebSettings().configure('ask', limits, '')
  let shown
  await advise(
    'new',
    'web',
    signal(),
    async (receiver, query) => {
      shown = [receiver, query]
      pause()
      return true
    },
    false
  )
  assert.deepEqual(shown, ['Exa (api.exa.ai)', 'Blender 软件用途'])
  assert.equal(commands.filter(c => c.startsWith('ai_web')).length, 0)
})

function dialog() {
  const ready = Promise.withResolvers(),
    answer = Promise.withResolvers()
  return {
    show: (...args) => {
      ready.resolve(args)
      return answer.promise
    },
    shown: ready.promise,
    answer: answer.resolve,
  }
}

test('unapproved load, protected, expired and dry run never call the UI reader or inspect other groups', async t => {
  const { commands, probes, policy } = await fixture(t)
  browser(t)
  await managerData(read(), signal(), () => false)
  assert.deepEqual(commands, ['get_layout_payload'])
  const own = { ...options, groups: ['inbox'] }
  const preview = await dryRun(own, signal())
  assert.equal(preview.names.size, 1)
  assert.ok(probes.length > 0)
  assert.ok(probes.every(ids => ids.length === 1 && ids[0] === 'new'))
  assert.ok(!commands.includes('set_layout_payload'))
  assert.ok(!commands.includes('get_icons'))
  probes.length = 0
  policy.entries.push({ topic: 'icons', choice: 'protect' })
  await assert.rejects(dryRun(own, signal()), /protected/)
  await assert.rejects(dryRun(own, AbortSignal.abort()))
  assert.equal(probes.length, 0)
  policy.entries = []
  await authorize(own, signal())
  const before = commands.length
  t.mock.method(Date, 'now', () => read().grant.expires + 1)
  await poll(signal())
  assert.equal(commands.length, before)
})

test('out-of-scope additions and later manual moves cause no trigger, probe, seen entry or activity', async t => {
  const { rows, probes, commands } = await fixture(t)
  browser(t)
  const other = rows.shift()
  await authorize({ ...options, groups: ['inbox'] }, signal())
  rows.push(other)
  assert.equal(await poll(signal()), undefined)
  assert.equal(probes.length, 0)
  assert.deepEqual(read().seen, [])
  assert.deepEqual(read().history, [])
  const layout = await readLayoutStrict('scroll')
  layout.scrollGroups[0].itemIds.push('zulu')
  layout.scrollGroups[1].itemIds = ['alpha']
  await writePersistedLayout(layout, 'scroll', layout.revision, false)
  assert.equal(await poll(signal()), undefined)
  assert.equal(probes.length, 0)
  assert.equal(commands.filter(c => c === 'automation_icons').length, 1)
})

test('undo and clear require explicit async true and retain approvals only for the same state', async t => {
  const { rows } = await fixture(t)
  browser(t)
  const add = rows.pop()
  await authorize(options, signal())
  const clearDialog = dialog(),
    pending = clear(read(), signal(), clearDialog.show)
  await clearDialog.shown
  rows.push(add)
  await poll(signal())
  clearDialog.answer(true)
  await pending
  const entry = read().history[0]
  assert.equal(entry.outcome, 'applied')
  for (const action of [
    ask => undoEntry(entry, signal(), ask),
    ask => clear(read(), signal(), ask),
  ]) {
    const d = dialog(),
      run = action(d.show)
    await d.shown
    assert.equal(await status(entry.ref), 'applied')
    d.answer(false)
    await run
    await action(async () => {
      throw Error('IPC unavailable')
    })
    await action(async () => 1)
    assert.deepEqual(read().history, [entry])
    assert.equal(await status(entry.ref), 'applied')
  }
  const c = new AbortController(),
    d = dialog(),
    waiting = undoEntry(entry, c.signal, d.show)
  await d.shown
  c.abort()
  await waiting
  d.answer(true)
  assert.equal(await status(entry.ref), 'applied')
  const changed = dialog(),
    stale = undoEntry(entry, signal(), changed.show)
  await changed.shown
  add.name = 'renamed'
  changed.answer(true)
  await assert.rejects(stale, /conflict/)
  add.name = 'new'
  assert.equal(await status(entry.ref), 'applied')
  const yes = dialog(),
    applied = undoEntry(entry, signal(), yes.show)
  await yes.shown
  yes.answer(true)
  await applied
  assert.equal(await status(entry.ref), 'undone')
  const approved = dialog(),
    discard = clear(read(), signal(), approved.show)
  await approved.shown
  approved.answer(true)
  await discard
  assert.deepEqual(read().history, [])
})

test('model and search: recheck approvals across shared history import, retry safely and meter sent requests once', async t => {
  const { rows, commands, model, meter, db } = await fixture(t)
  meter.capture = true
  await loadAiOrganizeSessions()
  meter.capture = false
  db.set(
    meter.historyKey,
    JSON.stringify({
      sessions: [
        {
          id: 'legacy',
          messages: [
            {
              role: 'assistant',
              id: 'old',
              content: 'offline',
              createdAt: Date.now(),
              usage: { model: 'legacy', requests: 1, inputTokens: 17, totalTokens: 17 },
            },
          ],
        },
      ],
    })
  )
  db.set(
    usageKey,
    JSON.stringify({
      version: 1,
      revision: 0,
      updatedAt: 0,
      imported: false,
      rows: {},
      cleared: {},
      budget: { tokens: 10 },
      notified: {},
    })
  )
  const ledger = () => JSON.parse(db.get(usageKey))
  const kinds = () =>
    Object.values(ledger().rows)
      .map(row => row.kind)
      .sort()
  browser(t)
  const app = rows.pop()
  createWebSettings().configure('ask', limits, '')
  await authorize({ ...options, suggest: true, web: true, model: true }, signal())
  app.name = 'Blender'
  rows.push(app)
  await poll(signal())
  const sends = () => commands.filter(c => c === 'pi_stream' || c === 'ai_web_search')
  for (const kind of ['model', 'web']) {
    const d = dialog(),
      request = advise('new', kind, signal(), d.show, false)
    await d.shown
    assert.deepEqual(sends(), [])
    d.answer(false)
    await request
    await advise(
      'new',
      kind,
      signal(),
      async () => {
        throw Error('IPC rejected')
      },
      false
    )
    const changed = dialog(),
      stale = advise('new', kind, signal(), changed.show, false)
    await changed.shown
    app.name = 'Krita'
    changed.answer(true)
    await assert.rejects(stale, /conflict/)
    app.name = 'Blender'
    const c = new AbortController(),
      abort = dialog(),
      stopped = advise('new', kind, c.signal, abort.show, false)
    await abort.shown
    c.abort()
    abort.answer(true)
    await stopped
    assert.deepEqual(sends(), [])
  }
  for (const key of ['model', 'baseUrl']) {
    const d = dialog(),
      p = advise('new', 'model', signal(), d.show, false)
    await d.shown
    const value = model[key]
    model[key] = key === 'model' ? 'gpt-4o' : 'https://example.invalid/v1'
    d.answer(true)
    await assert.rejects(p, /conflict/)
    model[key] = value
  }
  assert.deepEqual(sends(), [])
  assert.deepEqual(meter.events, [])
  meter.readError = true
  for (const kind of ['model', 'web']) {
    await assert.rejects(
      advise('new', kind, signal(), async () => true, false),
      UsageInitializationError
    )
    assert.deepEqual(sends(), [])
    assert.deepEqual(kinds(), [])
    assert.equal(ledger().imported, false)
  }
  assert.deepEqual(meter.events, ['history', 'history'])
  meter.readError = false
  const block = dialog(),
    stop = new AbortController()
  meter.wait = block.show
  const first = advise('new', 'web', stop.signal, async () => true, false)
  await block.shown
  assert.deepEqual(sends(), [])
  // The second approved request must join the same pending import, not create a
  // live row or reuse a destination that changes during the wait.
  const joined = Promise.withResolvers(),
    ready = usageAccess.ready
  const observer = t.mock.method(usageAccess, 'ready', () => {
    const pending = ready()
    joined.resolve()
    return pending
  })
  const concurrent = advise('new', 'model', signal(), async () => true, false)
  await joined.promise
  observer.mock.restore()
  const originalModel = model.model
  model.model = 'gpt-4o'
  stop.abort()
  block.answer(true)
  await Promise.all([assert.rejects(first, /conflict/), assert.rejects(concurrent, /conflict/)])
  model.model = originalModel
  assert.deepEqual(kinds(), ['history'])
  assert.deepEqual(sends(), [])
  assert.deepEqual(meter.events, ['history', 'history', 'history', 'import'])
  const modelDialog = dialog(),
    request = advise('new', 'model', signal(), modelDialog.show, false)
  await modelDialog.shown
  modelDialog.answer(true)
  assert.equal((await request).group, 'Development')
  assert.deepEqual(sends(), ['pi_stream'])
  const webDialog = dialog(),
    search = advise('new', 'web', signal(), webDialog.show, false)
  await webDialog.shown
  webDialog.answer(true)
  await search
  assert.deepEqual(sends(), ['pi_stream', 'ai_web_search'])
  assert.deepEqual(kinds(), ['history', 'model', 'search', 'task'])
  assert.equal(meter.events.filter(e => e === 'import').length, 1)
  assert.equal(feedback.messages.length, 1)
  assert.equal(feedback.messages[0][0], 'info')
  const late = dialog(),
    afterExpiry = advise('new', 'model', signal(), late.show, false)
  await late.shown
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now + 121_000)
  late.answer(true)
  await afterExpiry
  clock.mock.restore()
  const reply = dialog(),
    stopWeb = new AbortController()
  meter.search = reply.show
  const pending = advise('new', 'web', stopWeb.signal, async () => true, false)
  await reply.shown
  stopWeb.abort()
  reply.answer({ sent: true, hits: [] })
  await assert.rejects(pending, /conflict/)
  assert.deepEqual(kinds(), ['history', 'model', 'search', 'search', 'task'])
  assert.equal(feedback.messages.length, 1)
  meter.search = null
  meter.writeError = true
  await advise('new', 'web', signal(), async () => true, false)
  assert.deepEqual(feedback.messages.at(-1), ['error', '部分用量未能保存。'])
  const replaced = dialog(),
    afterGrant = advise('new', 'web', signal(), replaced.show, false)
  await replaced.shown
  await authorize({ ...options, suggest: true, web: true, model: true }, signal())
  replaced.answer(true)
  await afterGrant
  assert.deepEqual(sends(), ['pi_stream', 'ai_web_search', 'ai_web_search', 'ai_web_search'])
})
