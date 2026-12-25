import test from 'node:test'
import assert from 'node:assert/strict'
import { createCapabilityRegistry, success, refuse } from '../../contracts/index.ts'
import { F1 } from '../../contracts/tests/fixtures.ts'
import { restoreLayout, content } from '../../plans/layout.ts'
import { validatePersistedLayout } from '../../../icon-grid/domain/layoutValidation.ts'
import { applyWidgetResizeLayout } from '../../../icon-grid/domain/widgetResizeLayout.ts'
import { draftItems } from '../../draftLayout.ts'
import { initializeGroupLayout } from '../../groups/baseline.ts'
import { projectGroupLayout } from '../../groups/dockProjection.ts'
import {
  registerWidgetCapabilities,
  widgetSchemas,
  widgetCoverage,
  planWidgetChange,
} from './index.ts'

const widgetId = 'widget:new'
const destination = { page: 1, row: 1, column: 3 }
const add = { provider: 'placeholder', label: 'Focus', spanX: 2, spanY: 1, destination }
function setup(mode = 'paged') {
  const {
    plan: { context },
    preview,
  } = structuredClone(F1.first)
  const draft = {
    columns: 4,
    pageSize: 8,
    geometryKey: 'four',
    dockKeys: ['pin'],
    items: [
      { type: 'icon', key: 'wide', size: '2x2' },
      { type: 'icon', key: 'pin' },
      { type: 'icon', key: 'single' },
    ],
    slots: ['wide', null, null, null, null, null, 'single', null],
  }
  if (mode === 'scroll') {
    draft.scrollGroupItemsExplicit = true
    draft.scrollGroups = [
      { id: 'a', name: 'A', icon: 'grid', itemIds: ['wide'] },
      { id: 'b', name: 'B', icon: 'grid', itemIds: ['single'] },
    ]
  }
  Object.assign(preview, {
    mode,
    measurement: { columns: 4, rows: 2, width: 400, height: 200, geometryKey: 'four' },
    layoutRevision: 0,
    draft,
    original: structuredClone(draft),
  })
  preview.settings.target.launchpadGridViewMode = mode
  preview.settings.diffs = []
  context.layoutMode = mode
  context.scope = {
    allowedIds: ['page:1', 'page:2', 'a', 'b', 'wide', 'single', widgetId, 'widget:more', 'pin'],
    protectedIds: [],
    operations: Object.keys(widgetSchemas),
  }
  const state = { preview, protectedIds: [], reservedWidgetIds: [widgetId, 'widget:more'] }
  const changes = []
  const host = {
    read: () => state,
    stage(change) {
      changes.push(change)
      state.preview = structuredClone(change.preview)
      state.preview.revision++
      return success(state.preview)
    },
  }
  const grant = {
    callerId: context.callerId,
    version: context.authorizationVersion,
    expiresAt: 5,
    scope: context.scope,
  }
  const registry = createCapabilityRegistry({
    current: () => success(grant),
    now: () => 1,
    consume: () => assert.fail('no write authority'),
  })
  const unregister = registerWidgetCapabilities(registry, host)
  const request = {
    context,
    callId: 'call',
    signal: new AbortController().signal,
    confirmation: null,
  }
  const run = (id, args) => registry.execute({ id, args, version: 1 }, request)
  const apply = async (id, args) => {
    const r = await run(id, args)
    assert.equal(r.ok, true, JSON.stringify(r))
    return r.value
  }
  return { context, state, host, changes, grant, registry, unregister, request, run, apply }
}

test('RES-04:widget.add + widget.query: real metadata tile, authorized paging, no raw layout, local undo', async () => {
  const f = setup()
  assert.deepEqual(
    f.registry.list().map(x => x.id),
    widgetCoverage.map(c => c.key)
  )
  const info = await f.apply('widget.query', {})
  assert.deepEqual(info.templates, [
    { provider: 'placeholder', minSpanX: 1, minSpanY: 1, maxSpanX: 4, maxSpanY: 2 },
  ])
  const result = await f.apply('widget.add', add)
  assert.deepEqual(result.createdIds, [widgetId])
  assert.equal(result.diffs[0].risk, 'L2')
  assert.equal(JSON.stringify(result).includes('wide'), false)
  const { before, preview, diffs } = f.changes[0]
  assert.equal(diffs[0].recovery, 'undo')
  assert.equal(validatePersistedLayout(preview.draft).valid, true)
  assert.deepEqual(preview.draft.slots, ['wide', null, widgetId, null, null, null, 'single', null])
  assert.deepEqual(preview.draft.dockKeys, ['pin'])
  assert.deepEqual(
    content(restoreLayout(before.draft, preview.draft, preview.draft)),
    content(before.draft)
  )
  await f.apply('widget.add', { ...add, destination: { ...destination, page: 2 } })
  const first = await f.apply('widget.query', { limit: 1 })
  assert.equal(first.nextOffset, 1)
  assert.deepEqual(first.widgets[0].position, destination)
  assert.equal((await f.apply('widget.query', { offset: 1 })).widgets[0].id, 'widget:more')
  f.unregister()
  assert.equal((await f.run('widget.query', {})).reason, 'unavailable')
})

test('RES-04:widget.resize + widget.move: reject covered non-anchor cells, offer legal cross-page alternatives only, match UI span', async () => {
  const f = setup()
  const occupied = await f.apply('widget.add', {
    ...add,
    destination: { page: 1, row: 2, column: 2 },
  })
  assert.equal(occupied.blocked, 'occupied')
  assert.equal(f.changes.length, 0)
  assert.deepEqual(occupied.alternatives[0], destination)
  await f.apply('widget.add', add)
  const resize = { widgetId, spanX: 2, spanY: 2 }
  const result = await f.apply('widget.resize', resize)
  assert.equal(result.blocked, 'occupied')
  assert.equal(f.changes.length, 1)
  assert.deepEqual(result.alternatives[0], { page: 2, row: 1, column: 1 })
  await f.apply('widget.move', { widgetId, destination: result.alternatives[0] })
  const draft = f.state.preview.draft
  const ui = applyWidgetResizeLayout({
    ...draft,
    items: draftItems(draft),
    widgetId: 'new',
    nextSpanX: 2,
    nextSpanY: 2,
    revision: 0,
  })
  await f.apply('widget.resize', resize)
  assert.deepEqual(f.state.preview.draft.slots, ui.slots)
  assert.deepEqual(draftItems(f.state.preview.draft), ui.items)
  assert.deepEqual(f.state.preview.draft.dockKeys, ['pin'])
  assert.equal(
    (await f.apply('widget.move', { widgetId, destination: { ...destination, column: 4 } }))
      .blocked,
    'out-of-bounds'
  )
  f.state.protectedIds = ['page:2']
  assert.equal((await f.run('widget.delete', { widgetId })).reason, 'protected')
})

test('CAP-03: resize matches W03 projections with both a pinned icon and a pinned folder', async () => {
  const f = setup()
  for (const layout of [f.state.preview.draft, f.state.preview.original]) {
    layout.items.push({
      type: 'folder',
      id: 'work',
      name: 'Work',
      children: ['one', 'two'],
      size: '1x1',
    })
    layout.dockKeys = ['pin', null, 'folder:work']
  }
  await f.apply('widget.add', { ...add, spanX: 1 })
  const before = f.state.preview
  await f.apply('widget.resize', { widgetId, spanX: 2, spanY: 1 })
  for (const enabled of [true, false]) {
    const input = projectGroupLayout(before, enabled).value
    const expected = projectGroupLayout(f.state.preview, enabled).value
    const ui = applyWidgetResizeLayout({
      ...input,
      items: draftItems(input),
      widgetId: 'new',
      nextSpanX: 2,
      nextSpanY: 1,
      revision: 1,
    })
    assert.deepEqual(ui.slots, expected.slots)
    assert.deepEqual(ui.items, draftItems(expected))
    for (const key of ['pin', 'folder:work']) {
      assert.equal(ui.slots.filter(id => id === key).length, enabled ? 0 : 1)
    }
  }
  assert.deepEqual(f.state.preview.draft.dockKeys, ['pin', null, 'folder:work'])
})

test('RES-04:widget.configure + widget.delete preserve provider binding, redact private values, detect conflicting inverse', async () => {
  const f = setup()
  await f.apply('widget.add', add)
  const item = f.state.preview.draft.items.at(-1)
  Object.assign(item, { appWidgetId: 888, label: 'C:\\private', provider: 'C:\\secret' })
  const result = await f.apply('widget.query', {})
  assert.doesNotMatch(JSON.stringify(result), /private|secret|888|appWidgetId/)
  await f.apply('widget.configure', { widgetId, label: 'Work' })
  assert.equal(f.state.preview.draft.items.at(-1).appWidgetId, 888)
  const { before, preview } = f.changes[1]
  const live = structuredClone(preview.draft)
  live.items.at(-1).label = 'User edit'
  assert.throws(() => restoreLayout(before.draft, preview.draft, live))
  await f.apply('widget.delete', { widgetId })
  assert.deepEqual(f.state.preview.draft.items, f.state.preview.original.items)
  assert.deepEqual(f.state.preview.draft.slots, f.state.preview.original.slots)
})

test('RES-04:widget.move sidebar order uses first-fit; protect shifted icons, both groups and widget', async () => {
  const f = setup('scroll')
  await f.apply('widget.add', { ...add, destination: { groupId: 'a' } })
  assert.deepEqual((await f.apply('widget.query', {})).widgets[0].position, {
    groupId: 'a',
    position: 2,
    row: 1,
    column: 3,
  })
  const move = { widgetId, destination: { groupId: 'b', position: 1 } }
  for (const id of ['a', 'b', 'single', widgetId]) {
    f.state.protectedIds = [id]
    assert.equal((await f.run('widget.move', move)).reason, 'protected')
  }
  f.state.protectedIds = []
  await f.apply('widget.move', move)
  assert.deepEqual(
    f.state.preview.draft.scrollGroups.map(g => g.itemIds),
    [['wide'], [widgetId, 'single']]
  )
  assert.ok(f.changes[1].targetIds.includes('single'))
  await f.apply('widget.delete', { widgetId })
  assert.deepEqual(f.state.preview.draft.scrollGroups, f.state.preview.original.scrollGroups)
})

test('RES-04:widget.add W03 measured baseline, scoped alternative, no overlap repair or stale execute', async () => {
  const f = setup()
  const { preview } = f.state
  const result = initializeGroupLayout(
    preview,
    { paged: preview.original, scroll: null },
    ['wide', 'single', 'pin'].map(id => ({
      id,
      name: id,
      item_type: 'shortcut',
      path: '',
      target_path: '',
      origin: 'new',
      icon_base64: '',
    })),
    String
  )
  assert.equal(result.ok, true, JSON.stringify(result))
  Object.assign(f.state, result.value)
  f.state.protectedIds.push('page:2')
  const blocked = await f.apply('widget.add', { ...add, spanY: 2 })
  assert.deepEqual(blocked.alternatives, [])
  assert.equal(blocked.next, 'review-space')
  assert.equal(f.changes.length, 0)
  let n = 0
  f.host.read = () => {
    if (++n === 2) f.state.preview.revision++
    return f.state
  }
  assert.equal((await f.run('widget.add', add)).reason, 'conflict')
  assert.equal(f.changes.length, 0)
  f.state.preview.draft.slots = ['wide', 'single', null, null, null, null, null, null]
  assert.equal((await f.run('widget.add', add)).reason, 'conflict')
})

test('RES-04 rejects fake providers, forged configuration, invalid bounds, unavailable, stale baseline and revoked grants', async () => {
  const f = setup()
  for (const [override, reason] of [
    [{ provider: 'weather' }, 'unavailable'],
    [{ appWidgetId: 1 }, 'invalid'],
    [{ maxSpanX: 8 }, 'invalid'],
    [{ spanY: 0 }, 'invalid'],
    [{ spanX: 5 }, 'invalid'],
    [{ destination: { groupId: 'a' } }, 'invalid'],
  ]) {
    assert.equal((await f.run('widget.add', { ...add, ...override })).reason, reason)
  }
  f.context.mode = 'suggest'
  assert.equal((await f.run('widget.add', add)).reason, 'denied')
  f.context.mode = 'collaborate'
  f.grant.expiresAt = 1
  assert.equal((await f.run('widget.add', add)).reason, 'expired')
  f.grant.expiresAt = 5
  f.state.preview.layoutRevision++
  assert.equal((await f.run('widget.add', add)).reason, 'conflict')
  f.state.preview.layoutRevision--
  f.host.stage = () => refuse('conflict')
  assert.equal((await f.run('widget.add', add)).reason, 'conflict')
  assert.equal(f.changes.length, 0)
  const g = setup()
  await g.apply('widget.add', add)
  g.state.unavailableProviders = ['placeholder']
  assert.equal(
    (await g.run('widget.configure', { widgetId, label: 'Blocked' })).reason,
    'unavailable'
  )
  assert.equal((await g.apply('widget.query', {})).widgets[0].available, false)
  g.context.scope.allowedIds = []
  assert.equal((await g.apply('widget.query', {})).total, 0)
  assert.equal(
    planWidgetChange(g.state, g.context, { id: 'widget.delete', args: { widgetId } }).reason,
    'denied'
  )
})
