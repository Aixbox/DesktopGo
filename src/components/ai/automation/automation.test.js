import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'
import { readLayoutStrict, writePersistedLayout } from '../../icon-grid/services/layoutStore.ts'
import { active, day, defaults, empty, grant, tick, valid } from './schedule.ts'
import { plan, snapshot } from './planner.ts'
import { execute, status, undo } from './execution.ts'
import { advise, purposeOf } from './advice.ts'
import {
  authorize,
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
    inventory: async () => ids,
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
  const commands = []
  mockIPC((name, { key, payload, expectedRevision, auditIds }) => {
    commands.push(name)
    if (name === 'get_layout_payload') return db.get(key) ?? null
    if (name === 'get_icons') return { changed: rows }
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
  return { commands, s, trigger, policy, invalid, rows }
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
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  })
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request: async (k, ...args) => {
        const fn = args.at(-1)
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
  await resume()
  assert.equal(read().grant.paused, false)
  await revoke()
  assert.equal(read().grant, undefined)
  await undoEntry(entry, signal(), () => true)
  assert.equal(read().history[0].outcome, 'undone')
  await clear()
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
  await assert.rejects(
    advise(
      'new',
      'web',
      signal(),
      (receiver, query) => {
        assert.match(receiver, /Exa/)
        assert.equal(query, 'Blender 软件用途')
        pause()
        return true
      },
      false
    ),
    /conflict/
  )
  assert.equal(commands.filter(c => c.startsWith('ai_web')).length, 0)
})
