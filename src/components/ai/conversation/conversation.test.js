import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createModels,
  fauxProvider,
  fauxToolCall,
  fauxAssistantMessage as reply,
} from '@earendil-works/pi-ai'
import { executePiAgent } from '../piAgent.ts'
import { createElement } from 'react'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { F1, F2 } from '../contracts/tests/fixtures.ts'
import { readLayoutStrict, writePersistedLayout } from '../../icon-grid/services/layoutStore.ts'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'
import { createWorkspace } from './workspace.ts'
import { resolveScope, candidates } from './scope.ts'
import { publicValue } from '../runtime/privacy.ts'
import { renderModule } from '../renderAiTestModule.js'
import * as approval from './approval.ts'
import * as messages from './messages.ts'
import * as labels from '../effects/labels.ts'
import * as groups from '../groups/index.ts'
import * as settings from '../settings/index.ts'

const policy = { revision: 1, entries: [] }
const selection = {
  choice: { kind: 'all', layoutMode: 'scroll' },
  locked: true,
  suggest: false,
  web: false,
  generation: 1,
}
function mockStorage(t) {
  globalThis.window = { crypto: globalThis.crypto }
  setLayoutHistoryPaused(true)
  const db = new Map()
  mockIPC((name, { key, payload, expectedRevision }) => {
    if (name === 'get_layout_payload') return db.get(key) ?? null
    assert.equal(name, 'set_layout_payload')
    assert.equal(expectedRevision, JSON.parse(db.get(key) ?? '{}').revision ?? 0)
    db.set(key, payload)
  })
  t.after(() => {
    clearMocks()
    setLayoutHistoryPaused(false)
    delete globalThis.window
  })
}
function harness(layout, choice = selection, source = 'paged') {
  const icons = layout.items
    .filter(i => i.type === 'icon')
    .map(({ key }) => ({
      id: key,
      name: key,
      item_type: 'executable',
      path: 'C:\\private\\' + key,
    }))
  const inventory = { layout, icons, mode: 'scroll' }
  const { context, reserved } = resolveScope(
    choice,
    inventory,
    policy,
    source,
    's1',
    't1',
    '1:baseline'
  )
  const signal = new AbortController().signal
  const request = { context, signal, confirmation: null, callId: 'test' }
  let live = true,
    journal = { version: 1, revision: 0, records: [] }
  const storage = {
    read: async () => structuredClone(journal),
    write: async (next, revision) => {
      assert.equal(journal.revision, revision)
      journal = structuredClone(next)
    },
  }
  const saved = {
    ...F1.initial.settings,
    launchpadGridViewMode: source,
    ...(choice.choice.kind === 'settings' ? { launchOnStartup: false } : {}),
  }
  const values = structuredClone(saved)
  const port = {
    read: async keys =>
      Object.fromEntries(keys.map(k => [k, { saved: values[k], effective: values[k] }])),
    async write(changes, guard) {
      guard()
      for (const c of changes) values[c.key] = c.after.saved
    },
  }
  const current = () => (live ? context : undefined)
  const ws = createWorkspace({
    context,
    inventory,
    authority: approval.scopeAuthority(current, Date.now() + 60000),
    reserved,
    settings: { saved, effective: saved, baseline: context.baseline, revision: 8 },
    current: () => live,
    storage,
    measure: async () => F1.final.preview.measurement,
    change() {},
    ask() {
      throw Error('unexpected')
    },
  })
  const execute = (id, args) =>
    ws
      .bind()
      .registry.execute({ id, version: 1, args }, { ...request, callId: crypto.randomUUID() })
  async function call(id, args) {
    const result = await execute(id, args)
    assert.equal(result.ok, true, `${id}: ${JSON.stringify(result)}`)
    assert.ok(publicValue(result, context.scope.protectedIds), JSON.stringify(result))
    return result.value
  }
  const confirm = (plan, direction = 'submit', separate = []) =>
    approval.approve({
      plan,
      direction,
      separate,
      current,
      signal,
      port,
      storage,
      verify: async () => true,
      checkPolicy: async () => ({ ok: true, value: null }),
    })
  return {
    ws,
    context,
    call,
    execute,
    confirm,
    values,
    revoke: () => {
      live = false
    },
  }
}
const setting = (key, value) => ({ op: 'set', key, value })
test('W01 discovery loads real W03 and W04 staged tools without legacy snapshot or protected labels', async () => {
  const f = harness(F1.initial.scroll)
  await f.ws.load(null)
  const runtime = f.ws.bind(),
    provider = fauxProvider(),
    models = createModels(),
    events = [],
    sent = []
  models.setProvider(provider.provider)
  const names = Object.fromEntries(
    runtime.registry
      .list()
      .filter(info => runtime.context.scope.operations.includes(info.id))
      .map((info, i) => [info.id, `cap_${i + 1}`])
  )
  const tool = (id, args) => reply([fauxToolCall(id, args)], { stopReason: 'toolUse' })
  const discover = query => tool('discover_tools', { query })
  provider.setResponses([
    discover('settings.plan'),
    tool(names['settings.plan'], {
      changes: [setting('launchpadGridViewMode', 'scroll'), setting('iconSize', 'small')],
    }),
    discover('group.create'),
    tool(names['group.create'], { name: '开发工具', itemIds: ['vscode'] }),
    reply('review'),
  ])
  const result = await executePiAgent({
    runtime,
    requestId: 'req',
    sessionId: 's1',
    taskType: 'layout',
    config: { model: 'demo', reasoningEffort: 'none', apiKey: 'mock' },
    model: provider.getModel(),
    signal: new AbortController().signal,
    messages: [{ role: 'user', content: '切换到侧栏模式' }],
    loadSnapshot: () => assert.fail('unscoped legacy read'),
    emit() {},
    onEvent: e => events.push(e),
    streamFn(model, context, options) {
      sent.push(structuredClone(context.messages))
      return models.streamSimple(model, context, options)
    },
  })
  assert.equal(result.content, 'review')
  assert.equal(
    events.some(e => e.reason),
    false,
    JSON.stringify(events)
  )
  assert.equal(f.ws.plan().revision, 2)
  assert.ok(f.ws.bind().continuation)
  assert.doesNotMatch(JSON.stringify(sent), /C:\\\\private/)
})
test('L3 requires a fresh, separate local approval and never accepts confirmation arguments from Pi', async () => {
  const f = harness(F1.initial.scroll, { ...selection, choice: { kind: 'settings' } })
  const changes = [setting('launchOnStartup', true)]
  assert.equal((await f.execute('settings.plan', { changes, confirmation: true })).ok, false)
  await f.call('settings.plan', { changes })
  const plan = f.ws.plan()
  assert.equal(plan.confirmations[0].risk, 'L3')
  assert.equal((await f.confirm(plan)).reason, 'confirmation-required')
  assert.equal(f.values.launchOnStartup, false)
  assert.equal(
    (await f.confirm(plan, 'submit', [{ ...plan.confirmations[0], revision: 0 }])).reason,
    'confirmation-required'
  )
  assert.equal((await f.confirm(plan, 'submit', plan.confirmations)).ok, true)
  assert.equal(f.values.launchOnStartup, true)
})
test('A sidebar without group metadata scopes the same default group as W03 hydration', async () => {
  const layout = structuredClone(F1.initial.scroll)
  delete layout.scrollGroups
  delete layout.scrollGroupItemsExplicit
  const f = harness(layout, selection, 'scroll')
  await f.ws.load(null)
  const result = await f.call('group.query', {})
  assert.equal(result.groups.length, 1)
  assert.equal(result.groups[0].count, 4)
})
async function first(f) {
  await f.ws.load(null)
  await f.call('settings.plan', {
    changes: [
      setting('launchpadGridViewMode', 'scroll'),
      setting('iconSize', 'small'),
      setting('themeMode', 'dark'),
    ],
  })
  await f.call('group.plan', {
    source: 'list',
    groups: [
      { name: '开发工具', itemIds: ['vscode', 'git'] },
      { name: '游戏', itemIds: ['steam'] },
    ],
  })
  return f.ws.plan()
}
test('P0-01: real scoped registry → settings + groups → manual Git return → rename + remove theme → CAS commit and undo', async t => {
  mockStorage(t)
  for (const mode of ['paged', 'scroll'])
    await writePersistedLayout(F1.initial[mode], mode, 0, false)
  const before = await readLayoutStrict('scroll'),
    paged = await readLayoutStrict('paged'),
    f = harness(before)
  const original = await first(f)
  assert.ok(original.selectedDiffIds.includes('group.move:git'))
  const preview = (await f.ws.plans.preview(original)).value
  const edited = structuredClone(preview.draft.scrollGroups)
  edited[0].itemIds.unshift('git')
  edited[1].itemIds = ['vscode']
  const next = await f.ws.plans.edit({
    planId: original.planId,
    revision: original.revision,
    layoutRevision: preview.layoutRevision,
    geometryKey: preview.measurement.geometryKey,
    placements: [],
    groups: edited,
  })
  assert.equal(next.ok, true, JSON.stringify(next))
  await f.ws.load(next.value, true)
  assert.ok(!next.value.selectedDiffIds.includes('group.move:git'))
  assert.equal((await f.confirm(original)).ok, false)
  await f.call('group.edit', { groupId: edited[2].id, name: '娱乐' })
  await f.call('settings.plan', { changes: [setting('themeMode', 'light')] })
  const final = f.ws.plan()
  assert.deepEqual(
    final.selectedDiffIds.filter(id => id.startsWith('group.move:')),
    ['group.move:vscode', 'group.move:steam']
  )
  assert.equal(
    final.diffs.some(d => d.key === 'themeMode'),
    false
  )
  const result = await f.confirm(final)
  assert.equal(result.ok, true, JSON.stringify(result))
  const live = await readLayoutStrict('scroll')
  assert.equal(live.scrollGroups[2].name, '娱乐')
  assert.deepEqual(live.scrollGroups[0].itemIds, ['git', 'browser'])
  assert.deepEqual(live.dockKeys, ['pin'])
  assert.deepEqual(await readLayoutStrict('paged'), paged)
  assert.deepEqual(f.values, {
    launchpadGridViewMode: 'scroll',
    themeMode: 'light',
    iconSize: 'small',
  })
  const undo = await f.confirm(result.value, 'undo')
  assert.equal(undo.ok, true, JSON.stringify(undo))
  assert.deepEqual(f.values, F1.initial.settings)
  assert.deepEqual((await readLayoutStrict('scroll')).scrollGroups, before.scrollGroups)
})
test('P0-02: duplicate group labels resolve to IDs, fixed folder and Dock never enter scope', async () => {
  const layout = structuredClone(F1.initial.scroll)
  layout.scrollGroups = structuredClone(F2.sameName)
  layout.items.push({ type: 'folder', id: 'fixed', name: '固定', children: ['child'] })
  const choice = {
    ...selection,
    choice: {
      kind: 'background',
      containerId: 'home',
      source: 'launchpad',
      layoutMode: 'scroll',
      selectedIds: [],
    },
  }
  const f = harness(layout, choice, 'scroll')
  assert.deepEqual(
    candidates({ layout, mode: 'scroll' }).map(g => g.id),
    ['home', 'other']
  )
  assert.equal(f.context.scope.allowedIds.includes('other'), false)
  for (const id of ['folder:fixed', 'child', 'pin'])
    assert.ok(f.context.scope.protectedIds.includes(id))
  assert.throws(
    () =>
      harness(
        layout,
        { ...choice, choice: { ...choice.choice, containerId: 'removed' } },
        'scroll'
      ),
    /missing/
  )
  const original = harness(F1.initial.scroll, choice, 'scroll')
  await original.ws.load(null)
  const answer = await original.call('assistant.selection', {})
  assert.equal(answer.icons.length, 4)
  assert.ok(!JSON.stringify(answer).includes('private'))
  await original.call('layout.arrange', { groupIds: ['home'], priority: ['steam'] })
  original.revoke()
  assert.equal((await original.execute('group.query', {})).ok, false)
})
test('Deselecting the mode invalidates dependent moves and prior confirmation; revoked contexts fail closed', async () => {
  const f = harness(F1.initial.scroll)
  const plan = await first(f)
  const mode = plan.diffs.find(d => d.key === 'launchpadGridViewMode')
  await f.ws.patch({ deselect: [mode.id] })
  assert.equal(
    f.ws.plan().selectedDiffIds.some(id => id.startsWith('group.')),
    false
  )
  assert.equal((await f.confirm(plan)).ok, false)
  f.revoke()
  assert.equal((await f.confirm(f.ws.plan())).ok, false)
})
test('Clarifications and system approval are separate semantic controls', () => {
  const { QuestionCard, PlanCard } = renderModule('./conversation/Cards.tsx', {
    react: React,
    './messages': messages,
    '../effects/labels': labels,
    './approval': approval,
    '../groups': groups,
    '../settings': settings,
  })
  const html = renderToStaticMarkup(
    createElement(QuestionCard, {
      question: {
        questionId: 'q',
        prompt: 'Which?',
        options: [{ label: 'one', id: '1' }],
        multiple: true,
        allowText: true,
        allowSkip: true,
      },
      english: true,
    })
  )
  assert.match(html, /checkbox/)
  assert.match(html, /Custom answer/)
  assert.match(html, /Skip/)
  assert.doesNotMatch(html, /Confirm application/)
  const plan = {
    ...F1.first.plan,
    diffs: [
      {
        id: 'hotkey',
        kind: 'setting',
        key: 'searchShortcut',
        risk: 'L3',
        dependsOn: [],
        saved: 'Ctrl+A',
        target: 'Ctrl+B',
      },
    ],
    selectedDiffIds: ['hotkey'],
  }
  const card = renderToStaticMarkup(
    createElement(PlanCard, {
      plan,
      english: true,
      controller: { get: () => ({ review: 'submit' }) },
    })
  )
  assert.match(card, /Approve this system effect separately/)
  assert.match(card, /disabled="">Confirm application/)
})
