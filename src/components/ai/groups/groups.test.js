import assert from 'node:assert/strict'
import test from 'node:test'
import { createCapabilityRegistry, success } from '../contracts/index.ts'
import { F1, F2 } from '../contracts/tests/fixtures.ts'
import { deleteScrollGroup } from '../../icon-grid/scroll/scrollGroupLayout.ts'
import {
  groupSchemas,
  groupCoverage,
  initializeGroupLayout,
  planGroupChange,
  registerGroupCapabilities,
  reserveLayoutIds,
} from './index.ts'

function fixture() {
  const { preview, plan } = structuredClone(F1.first)
  const context = plan.context
  const state = {
    preview,
    currentGroupId: 'home',
    reservedGroupIds: ['dev', 'game', 'new'],
    reservedFolderId: 'folder:new',
    protectedIds: [],
  }
  context.scope.operations = ['group.query', ...Object.keys(groupSchemas)]
  context.scope.allowedIds.push(
    'new',
    'folder:new',
    'other',
    'folder:work',
    'one',
    'two',
    'fixed',
    'child',
    'folder:fixed',
    'pin'
  )
  function planChange(id, args) {
    return planGroupChange(state, context, { id, args })
  }
  function apply(id, args) {
    const result = planChange(id, args)
    assert.equal(result.ok, true, JSON.stringify(result))
    state.preview = result.value.preview
    state.currentGroupId = result.value.currentGroupId
    state.preview.revision++
    return result.value
  }
  return { state, context, planChange, apply, groups: () => state.preview.draft.scrollGroups }
}
function addFolder(f, id = 'work', children = ['one', 'two']) {
  f.state.preview.draft.items.push({ type: 'folder', id, children, name: 'Tools', size: '1x1' })
  f.groups()[0].itemIds.push(`folder:${id}`)
}
function runtime(f) {
  const { context, state } = f
  let stages = 0
  const registry = createCapabilityRegistry({
    now: () => 1,
    current: () =>
      success({
        callerId: context.callerId,
        version: context.authorizationVersion,
        expiresAt: 5,
        scope: context.scope,
      }),
  })
  const host = {
    read: () => state,
    stage(change) {
      stages++
      state.preview = change.preview
      state.preview.revision++
      return success(state.preview)
    },
  }
  const unregister = registerGroupCapabilities(registry, host)
  const request = {
    context,
    callId: 'call',
    signal: new AbortController().signal,
    confirmation: null,
  }
  function run(id, args) {
    return registry.execute({ id, args, version: 1 }, request)
  }
  return { run, host, registry, request, unregister, stages: () => stages }
}

test('P0-03: edit, reorder and move a whole folder by ID, preserving both children and Dock', () => {
  const f = fixture()
  addFolder(f)
  const base = structuredClone(f.state.preview)
  const created = f.apply('group.create', { name: 'New', position: 2 })
  assert.deepEqual(created.before, base)
  assert.deepEqual(created.createdIds, ['new'])
  assert.deepEqual(f.groups()[1].itemIds, [])
  f.apply('group.edit', { groupId: 'new', name: '目录', icon: 'book' })
  const old = structuredClone(f.groups())
  f.apply('group.reorder', { groupIds: ['new', 'home', 'game', 'dev'] })
  assert.deepEqual(f.groups(), [old[1], old[0], old[3], old[2]])
  assert.equal(f.state.currentGroupId, 'home')
  f.apply('group.move', { targetId: 'new', itemIds: ['folder:work', 'browser'] })
  assert.deepEqual(f.groups()[0], {
    id: 'new',
    name: '目录',
    icon: 'book',
    itemIds: ['browser', 'folder:work'],
  })
  assert.deepEqual(f.state.preview.draft.items, base.draft.items)
  assert.deepEqual(f.state.preview.draft.dockKeys, base.draft.dockKeys)
  f.apply('group.sort', { groupId: 'new', itemIds: ['folder:work', 'browser'] })
  assert.deepEqual(f.groups()[0].itemIds, ['folder:work', 'browser'])
  f.apply('group.move', { targetId: 'dev', itemIds: ['folder:work'], position: 2 })
  assert.deepEqual(f.groups()[3].itemIds, ['vscode', 'folder:work', 'git'])
})

test('P0-04: UI-compatible first/middle removal, explicit destination and final survivor', () => {
  for (const id of ['home', 'dev', 'game']) {
    const f = fixture()
    const expected = deleteScrollGroup(f.groups(), id)
    f.apply('group.delete', { groupIds: [id] })
    assert.deepEqual(f.groups(), expected)
    assert.equal(f.state.currentGroupId, id === 'home' ? 'dev' : 'home')
  }
  const f = fixture()
  f.apply('group.create', { name: 'empty' })
  f.apply('group.delete', { groupIds: ['new'] })
  f.apply('group.delete', { groupIds: ['dev'], targetId: 'game' })
  assert.deepEqual(f.groups()[1].itemIds, ['steam', 'vscode', 'git'])
  f.apply('group.delete', { groupIds: ['game'] })
  assert.equal(f.planChange('group.delete', { groupIds: ['home'] }).reason, 'invalid')
  const multi = fixture()
  const result = multi.apply('group.delete', { groupIds: ['dev', 'home'] })
  assert.deepEqual(multi.groups()[0].itemIds, ['steam', 'browser', 'vscode', 'git'])
  assert.equal(result.currentGroupId, 'game')
  assert.deepEqual(
    result.migrations.map(m => m.targetId),
    ['game', 'game']
  )
})

test('P0-04: merge preserves original target and honors requested vs sidebar order', () => {
  for (const order of ['specified', 'sidebar']) {
    const f = fixture()
    const target = f.groups()[1]
    f.apply('group.merge', { groupIds: ['game', 'home'], targetId: 'dev', order })
    assert.deepEqual(f.groups(), [
      {
        ...target,
        itemIds: [
          'vscode',
          'git',
          ...(order === 'specified' ? ['steam', 'browser'] : ['browser', 'steam']),
        ],
      },
    ])
  }
})

test('P0-02: duplicate names require ID, bounded ordered reads and protected members stay private', async () => {
  const f = fixture()
  f.state.preview.draft.scrollGroups = structuredClone(F2.sameName)
  f.state.preview.draft.items.push({
    type: 'folder',
    id: 'fixed',
    name: 'secret',
    children: ['child', 'two'],
  })
  const { run } = runtime(f)
  const matches = await run('group.query', { name: '常用' })
  assert.equal(matches.value.ambiguous, true)
  assert.deepEqual(
    matches.value.groups.map(g => g.id),
    F2.question.candidateIds
  )
  assert.ok(matches.value.groups[0].current)
  assert.equal(matches.value.groups[1].count, 0)
  assert.equal((await run('group.query', { order: 2 })).value.groups[0].id, 'other')
  const page = await run('group.query', { groupId: 'home', offset: 1, limit: 2 })
  assert.deepEqual(page.value.groups[0].itemIds, ['git', 'steam'])
  assert.equal(page.value.nextOffset, 3)
  assert.equal(
    (await run('group.plan', { source: 'list', groups: [{ name: '常用', itemIds: ['steam'] }] }))
      .reason,
    'conflict'
  )
  const old = structuredClone(f.groups()[1])
  f.apply('group.edit', { groupId: 'home', name: '常用一' })
  assert.deepEqual(f.groups()[1], old)
  assert.equal(
    f.planChange('group.move', { itemIds: ['folder:fixed'], targetId: 'home' }).reason,
    'protected'
  )
})

test('P0-01,05: list plan reproduces F1, accepted purposes reuse existing groups; unknowns stay', () => {
  const f = fixture()
  f.state.preview.draft = structuredClone(F1.initial.scroll)
  const result = f.apply('group.plan', {
    source: 'list',
    groups: [
      { name: '开发工具', icon: 'code', itemIds: ['git', 'vscode'] },
      { name: '游戏', icon: 'gamepad', itemIds: ['steam'] },
    ],
  })
  assert.deepEqual(f.state.preview.draft, F1.first.preview.draft)
  assert.deepEqual(result.diffs[0].dependsOn, ['mode'])
  f.state.preview = structuredClone(F1.dragged.preview)
  f.apply('group.edit', { groupId: 'game', name: '娱乐' })
  assert.deepEqual(f.state.preview.draft, F1.final.preview.draft)
  f.state.classification = [{ id: 'git', purpose: '开发工具', category: '终端' }]
  const move = f.apply('group.plan', { source: 'purpose', itemIds: ['git', 'browser'] })
  assert.deepEqual(move.unresolved, ['browser'])
  assert.deepEqual(f.groups()[1].itemIds, ['vscode', 'git'])
  assert.deepEqual(f.groups()[0].itemIds, ['browser'])
  f.apply('group.plan', { source: 'category', itemIds: ['git'] })
  assert.equal(f.groups()[3].name, '终端')
  assert.ok(!f.state.preview.draft.items.some(i => i.type === 'folder'))
})

test('P0-05: arrange stays in selected group; folder-only uses second group, not first', () => {
  const f = fixture()
  const base = structuredClone(f.state.preview.draft)
  f.apply('layout.arrange', { groupIds: ['dev'], priority: ['git'] })
  assert.deepEqual(f.groups()[1].itemIds, ['git', 'vscode'])
  assert.deepEqual(f.groups()[0], base.scrollGroups[0])
  assert.deepEqual(f.state.preview.draft.items, base.items)
  f.apply('folder.create', { groupId: 'dev', name: 'Sources', itemIds: ['vscode', 'git'] })
  assert.deepEqual(f.groups()[1].itemIds, ['folder:new'])
  assert.deepEqual(f.state.preview.draft.items.find(i => i.type === 'folder').children, [
    'git',
    'vscode',
  ])
  assert.deepEqual(f.groups()[0], base.scrollGroups[0])
})

test('GRP-07 initializes each absent mode from catalog only and respects historical target', () => {
  const f = fixture()
  const icons = F1.initial.paged.items.map(i => ({
    id: i.key,
    item_type: i.key === 'pin' ? 'special' : 'shortcut',
  }))
  const layouts = structuredClone(F1.initial)
  layouts.paged.slots.reverse()
  const before = structuredClone(layouts)
  const init = (preview, layouts) =>
    initializeGroupLayout(preview, layouts, icons, i => `Grid ${i + 1}`)
  const loaded = init(f.state.preview, layouts)
  assert.deepEqual(loaded.value.preview.draft.scrollGroups, F2.only)
  assert.deepEqual(loaded.value.protectedIds, ['pin'])
  assert.deepEqual(loaded.value.preview.original, layouts.scroll)
  assert.deepEqual(layouts, before)
  const blank = { ...f.state.preview, layoutRevision: 0 }
  const result = init(blank, { ...layouts, scroll: null })
  assert.equal(result.value.preview.original, null)
  assert.deepEqual(
    result.value.preview.draft.scrollGroups[0].itemIds,
    icons.map(i => i.id)
  )
  assert.equal(result.value.preview.draft.columns, 6)
  assert.equal(init(blank, layouts).reason, 'conflict')
  const paged = { ...blank, mode: 'paged', settings: { ...blank.settings, diffs: [], target: {} } }
  f.state.preview = init(paged, { ...layouts, paged: null }).value.preview
  assert.equal(f.planChange('group.create', { name: 'Game' }).reason, 'unavailable')
  f.state.preview.draft = structuredClone(layouts.paged)
  f.apply('layout.arrange', { priority: ['git'] })
  assert.equal(f.state.preview.draft.slots[0], 'git')
  f.apply('folder.create', { name: 'Dev', itemIds: ['vscode', 'git'] })
  assert.ok(f.state.preview.draft.slots.includes('folder:new'))
  assert.equal(f.state.preview.draft.scrollGroups, undefined)
  assert.deepEqual(layouts, before)
  assert.equal(new Set(reserveLayoutIds(3).reservedGroupIds).size, 3)
})

test('invalid operations fail atomically: destination, duplicate, protected, unselected, malformed', () => {
  const f = fixture()
  const base = structuredClone(f.state)
  for (const [id, args] of [
    ['group.create', { name: '  ' }],
    ['group.create', { name: '游戏' }],
    ['group.create', { name: 'new', icon: 'shell' }],
    ['group.delete', { groupIds: ['dev', 'game', 'home'] }],
    ['group.delete', { groupIds: ['home'], targetId: 'home' }],
    ['group.move', { itemIds: ['git'], targetId: 'dev' }],
    ['group.move', { itemIds: ['git'], targetId: 'other' }],
    ['group.move', { itemIds: ['pin'], targetId: 'dev' }],
    ['group.move', { itemIds: ['git', 'git'], targetId: 'home' }],
    ['group.merge', { groupIds: ['game', 'dev'], targetId: 'game' }],
    ['group.merge', { groupIds: ['game'] }],
    ['group.edit', { groupId: 'dev', name: 'New', order: 1 }],
    ['group.sort', { groupId: 'dev', itemIds: ['git'] }],
    ['group.reorder', { groupIds: ['dev', 'home'] }],
    [
      'group.plan',
      {
        source: 'list',
        groups: [
          { name: 'First', itemIds: ['git'] },
          { targetId: 'game', itemIds: ['git'] },
        ],
      },
    ],
    ['folder.create', { name: 'mixed', itemIds: ['browser', 'git'], groupId: 'home' }],
  ])
    assert.equal(f.planChange(id, args).ok, false, JSON.stringify(args))
  assert.deepEqual(f.state, base)
  f.context.scope.allowedIds = f.context.scope.allowedIds.filter(i => i !== 'game')
  assert.equal(
    f.planChange('group.move', { itemIds: ['steam'], targetId: 'home' }).reason,
    'denied'
  )
  f.context.scope.allowedIds.push('game')
  f.state.protectedIds = ['steam']
  assert.equal(f.planChange('group.delete', { groupIds: ['game'] }).reason, 'protected')
  f.groups()[0].itemIds.push('steam')
  assert.equal(f.planChange('group.edit', { groupId: 'home', name: 'Work' }).reason, 'invalid')
})

test('widgets, special entries and fixed members are excluded even when listed in grants', async () => {
  const f = fixture()
  const widget = {
    type: 'widget',
    id: 'clock',
    provider: 'clock',
    label: 'Clock',
    spanX: 1,
    spanY: 1,
  }
  f.state.preview.draft.items.push(widget, { type: 'icon', key: 'desktopgo-hidden-icons' })
  const protectedIds = ['widget:clock', 'desktopgo-hidden-icons']
  f.groups()[1].itemIds.splice(1, 0, ...protectedIds)
  f.context.scope.allowedIds.push(...protectedIds)
  const { run } = runtime(f)
  const result = await run('group.query', { groupId: 'dev' })
  assert.deepEqual(result.value.groups[0].itemIds, ['vscode', 'git'])
  for (const id of protectedIds)
    assert.equal(
      f.planChange('group.move', { itemIds: [id], targetId: 'home' }).reason,
      'protected'
    )
  f.apply('layout.arrange', { groupIds: ['dev'], priority: ['git'] })
  assert.deepEqual(f.groups()[1].itemIds, ['git', ...protectedIds, 'vscode'])
  assert.equal(f.planChange('group.delete', { groupIds: ['dev'] }).reason, 'protected')
})

test('CAP: registered operations preview only, deny revoked scope, stale reads, no-op and cancellation', async () => {
  const f = fixture()
  const r = runtime(f)
  assert.equal(r.registry.list().length, 1 + Object.keys(groupSchemas).length)
  assert.deepEqual(
    groupCoverage.map(row => row.key).sort(),
    r.registry
      .list()
      .map(c => c.id)
      .sort()
  )
  assert.ok(
    groupCoverage.every(row => row.tests.length && row.entry && row.desktopGoCli.includes(row.key))
  )
  const args = { name: 'Work', itemIds: ['steam'] }
  assert.equal(
    (await r.registry.validate({ id: 'group.create', args, version: 1 }, r.request)).ok,
    true
  )
  assert.equal(r.stages(), 0)
  const result = await r.run('group.create', args)
  assert.equal(result.ok, true)
  assert.equal(r.stages(), 1)
  assert.ok(!JSON.stringify(result).includes('pin'))
  assert.deepEqual(f.groups().at(-1).itemIds, ['steam'])
  await r.run('group.edit', { groupId: 'new', name: 'Work' })
  f.context.mode = 'suggest'
  assert.equal((await r.run('group.edit', { groupId: 'new', name: 'Other' })).reason, 'denied')
  f.context.mode = 'collaborate'
  f.context.baseline = F2.changedBaseline
  assert.equal((await r.run('group.query', {})).reason, 'conflict')
  f.context.baseline = 'b5'
  let reads = 0
  r.host.read = () => {
    if (++reads === 2) f.state.preview.revision++
    return f.state
  }
  assert.equal((await r.run('group.edit', { groupId: 'new', name: 'Other' })).reason, 'conflict')
  r.request.signal = AbortSignal.abort()
  assert.equal((await r.run('group.query', {})).reason, 'cancelled')
  assert.equal(r.stages(), 1)
  r.unregister()
  assert.deepEqual(r.registry.list(), [])
})
