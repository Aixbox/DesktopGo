import test from 'node:test'
import assert from 'node:assert/strict'
import { createPiTools } from './piTools.ts'
import { frequentShortcuts } from './smartLayout.ts'
import { arrangeCardLayout, checkDraft, compactCardLayout } from './draftLayout.ts'
import { createCanonicalLayoutSnapshot } from '../icon-grid/domain/canonicalLayout.ts'
import { prepareMeasuredPagedLayout } from '../icon-grid/domain/pagedLayoutHydration.ts'
import { hydrateItems } from '../icon-grid/services/layoutStore.ts'

function fixture(count, columns = 6, rows = 4, frequent = []) {
  const icons = Array.from({ length: count }, (_, i) => ({
    key: `app-${i + 1}`,
    name: `App ${i + 1}`,
    item_type: 'shortcut',
  }))
  const ids = icons.map(icon => icon.key)
  const pageSize = columns * rows
  const slots = Array(Math.ceil(count / pageSize) * pageSize).fill(null)
  slots.splice(0, count, ...ids)
  const layout = {
    items: ids.map(key => ({ type: 'icon', key })),
    slots,
    columns,
    pageSize,
    dockKeys: [],
  }
  const snapshot = { scope: 'paged', icons, layout, version: 'v', dock: layout.dockKeys }
  const state = createPiTools({
    load: async () => snapshot,
    signal: new AbortController().signal,
    frequent,
  })
  const call = async (name, args = {}) =>
    (await state.tools.find(t => t.name === name).execute(name, args)).details
  const draft = () => state.result().draft.layout
  return { call, draft, ids, snapshot, layout }
}

test('usage is opt-out and local; new wide folders expose frequent children, including later batches', async () => {
  const entries = {
    'app-3': { launchCount: 1, lastLaunchedAt: 500 },
    'app-7': { launchCount: 3, lastLaunchedAt: 300 },
    'app-5': { launchCount: 3, lastLaunchedAt: 400 },
    'app-4': { launchCount: 6, lastLaunchedAt: 200 },
  }
  assert.deepEqual(frequentShortcuts({ enabled: false, entries }), [])
  const frequent = frequentShortcuts({ enabled: true, entries })
  assert.deepEqual(frequent, ['app-4', 'app-5', 'app-7'])
  const { call, draft, ids } = fixture(12, 6, 4, frequent)
  const group = (...icon_keys) =>
    call('organize_icons', { groups: [{ folder_name: '开发', icon_keys }] })
  await group('i1', 'i2', 'i3')
  const first = draft().items[0]
  assert.equal(first.size, '1x1')
  await group('i5', 'i4')
  const folder = draft().items.find(item => item.id === first.id)
  assert.equal(folder.size, '2x1')
  assert.deepEqual(folder.children, ['app-4', 'app-5', 'app-1', 'app-2', 'app-3'])
  assert.equal(draft().slots[0], 'app-7')
  assert.equal(draft().slots[6], `folder:${first.id}`)
  const report = await call('get_layout')
  assert.deepEqual(report.occupiedCells, [9])
  assert.equal(report.firstRowAnchors[0], 'i7')
  const read = JSON.stringify([report, await call('icons_list')])
  assert.doesNotMatch(read, /launchCount|lastLaunchedAt|frequent|app-7/)
  checkDraft(createCanonicalLayoutSnapshot(draft()), ids)
})

test('ordered priorities win over frequency and invalid priorities preserve the last draft', async () => {
  const { call, draft, layout, ids } = fixture(14, 5, 4, ['app-13', 'app-4'])
  layout.dockKeys.push(layout.slots[13])
  layout.slots[13] = null
  await call('organize_icons', {
    groups: [
      { folder_name: '游戏', icon_keys: ['i1', 'i2'] },
      { folder_name: '工作', icon_keys: ['i3', 'i4'], folder_size: '2x2' },
    ],
  })
  const folder = (await call('get_layout')).folders.find(item => item.name === '工作')
  await call('arrange_layout', { priority: ['i8', 'i6', folder.id] })
  const before = structuredClone(draft())
  assert.deepEqual(before.slots.slice(0, 3), ['app-8', 'app-6', folder.id])
  assert.deepEqual(before.dockKeys, ['app-14'])
  assert.deepEqual(before.items.find(item => item.name === '工作').children, ['app-3', 'app-4'])
  for (const priority of [['i14'], ['i3'], ['folder:unknown'], ['i8', 'i8']])
    await assert.rejects(call('arrange_layout', { priority }), /top-level|distinct/)
  assert.deepEqual(draft(), before)
  checkDraft(createCanonicalLayoutSnapshot(before), ids)
})

test('balanced pages avoid a lone tail without adding a page, including after grid hydration', async () => {
  const { call, draft, ids } = fixture(25)
  await call('arrange_layout')
  const smart = draft()
  const report = await call('get_layout')
  assert.equal(report.itemsPerPage.length, 2)
  assert.ok(report.itemsPerPage[1] >= 6)
  assert.deepEqual(smart.slots.filter(Boolean), ids)
  assert.deepEqual(arrangeCardLayout(smart, []).slots, smart.slots)
  const compact = compactCardLayout(smart)
  assert.equal(compact.slots.slice(24).filter(Boolean).length, 1)
  const items = hydrateItems(
    ids.map(id => ({ id })),
    smart.items
  )
  const hydrated = prepareMeasuredPagedLayout({
    layout: smart,
    items,
    slots: smart.slots,
    dockKeys: [],
    geometry: { key: 'grid', rows: 4, columns: 6 },
  })
  assert.deepEqual(hydrated.slots, smart.slots)
})

test('wide categories form two even rows and a full page falls back to filling gaps', async () => {
  const { call, draft, ids } = fixture(29, 6, 4, ['app-29'])
  await call('organize_icons', {
    groups: ['开发', '文档', '画图', '娱乐'].map((name, i) => ({
      folder_name: name,
      icon_keys: Array.from({ length: 6 }, (_, j) => `i${i * 6 + j + 1}`),
    })),
  })
  const zones = (await call('get_layout')).home
  assert.deepEqual(zones.rows.slice(0, 3), ['FF..FF', 'FF..FF', '......'])
  await call('arrange_layout', { style: 'balanced' })
  const smart = draft()
  assert.deepEqual(smart.slots.slice(0, 5), [ids[28], ...ids.slice(24, 28)])
  assert.deepEqual(
    [6, 12].map(start => smart.slots.slice(start, start + 6).filter(Boolean).length),
    [2, 2]
  )
  assert.ok(smart.items.filter(f => f.type === 'folder').every(f => f.size === '2x1'))
  assert.deepEqual(smart, arrangeCardLayout(smart, ['app-29'], 'balanced'))
  const full = fixture(10, 4, 2, ['app-10'])
  await full.call('organize_icons', {
    groups: [{ folder_name: '工作', icon_keys: ['i1', 'i2', 'i3'] }],
  })
  assert.equal(full.draft().slots.length, 8)
  assert.equal(full.draft().slots[0], 'app-10')
  checkDraft(full.draft(), full.ids)
})

test('smart scroll order stays inside each named grid, including priority items', async () => {
  const { call, draft, ids, layout, snapshot } = fixture(8, 4, 2, ['app-8', 'app-4'])
  snapshot.scope = 'scroll'
  layout.scrollGroups = ['工作', '娱乐'].map((name, i) => ({
    id: String(i),
    name,
    icon: 'grid',
    itemIds: ids.slice(i * 4, i * 4 + 4),
  }))
  await call('arrange_layout', { priority: ['i6'] })
  assert.deepEqual(
    draft().scrollGroups.map(g => g.itemIds),
    [
      ['app-4', 'app-1', 'app-2', 'app-3'],
      ['app-6', 'app-8', 'app-5', 'app-7'],
    ]
  )
  checkDraft(createCanonicalLayoutSnapshot(draft()), ids)
  await assert.rejects(call('arrange_layout', { style: 'folders_only' }), /paged layout/)
})

function nineFolders() {
  return Array.from({ length: 9 }, (_, i) => ({
    folder_name: `分类 ${i + 1}`,
    icon_keys: [`i${2 * i + 1}`, `i${2 * i + 2}`],
  }))
}

test('nine folders form two upper blocks and loose icons form two lower blocks with a cross of whitespace', async () => {
  const { call, draft, layout, ids } = fixture(103, 12, 6)
  layout.dockKeys = [ids[102]]
  layout.slots[102] = null
  const report = await call('organize_icons', { groups: nineFolders() })
  assert.deepEqual(report.home.rows, [
    '..FFF..FF...',
    '..FF...FF...',
    '............',
    'IIIII..IIIII',
    'IIIII..IIIII',
    'IIIII..IIIII',
  ])
  assert.equal(report.home.foldersOnly, false)
  assert.deepEqual((await call('get_layout')).home, report.home)
  const before = draft()
  assert.deepEqual(before.dockKeys, [ids[102]])
  assert.deepEqual(arrangeCardLayout(before, [], 'zones').slots, before.slots)
  const result = await call('arrange_layout', { style: 'folders_only' })
  assert.deepEqual(result.itemsPerPage, [9, 72, 12])
  assert.equal(result.home.foldersOnly, true)
  assert.equal(result.home.icons, 0)
  assert.deepEqual(draft().items, before.items)
  assert.deepEqual(draft().dockKeys, before.dockKeys)
  assert.deepEqual(draft().slots.slice(72).filter(Boolean), ids.slice(18, 102))
  assert.deepEqual(arrangeCardLayout(before, [], 'folders_only'), draft())
  const items = hydrateItems(
    ids.map(id => ({ id })),
    draft().items
  )
  const hydrated = prepareMeasuredPagedLayout({
    layout: draft(),
    items,
    slots: draft().slots,
    dockKeys: draft().dockKeys,
    geometry: { key: 'grid', columns: 12, rows: 6 },
  })
  assert.deepEqual(hydrated.slots, draft().slots)
  checkDraft(createCanonicalLayoutSnapshot(draft()), ids)
  await call('arrange_layout', { style: 'zones' })
  assert.deepEqual(draft().slots, before.slots)
  await call('arrange_layout', { style: 'folders_only' })
  const afterBatch = await call('organize_icons', {
    groups: [{ folder_name: '新增', icon_keys: ['i19', 'i20'] }],
  })
  assert.equal(afterBatch.home.foldersOnly, true)
  assert.equal(afterBatch.home.folders, 10)
})

test('batch moves start at the requested position, skip occupied footprints and continue across pages', async () => {
  const { call, draft, ids, layout } = fixture(22, 4, 3)
  layout.items[12].size = '2x2'
  layout.slots = [
    ...ids.slice(0, 12),
    ids[12],
    null,
    ids[13],
    ids[14],
    null,
    null,
    ...ids.slice(15),
  ]
  const icon_keys = Array.from({ length: 10 }, (_, i) => `i${i + 1}`)
  await call('move_to_page', { icon_keys, page: 2, position: 7 })
  assert.deepEqual(draft().slots.slice(10, 24), layout.slots.slice(10, 24))
  assert.deepEqual(draft().slots.slice(24).filter(Boolean), [ids[21], ...ids.slice(0, 10)])
  checkDraft(createCanonicalLayoutSnapshot(draft()), ids)
})

test('a dedicated folder page is created when the whole draft previously fit on one page', async () => {
  const { call, draft, ids, layout } = fixture(28, 11, 7)
  await assert.rejects(call('arrange_layout', { style: 'folders_only' }), /No folders/)
  layout.items.push({
    type: 'widget',
    id: 'clock',
    provider: 'time',
    label: 'Clock',
    spanX: 2,
    spanY: 1,
  })
  layout.slots[30] = 'widget:clock'
  const groups = nineFolders()
  groups[0].folder_size = '2x2'
  groups[1].folder_size = '1x2'
  const { home } = await call('organize_icons', { groups })
  assert.ok(home.rows.every(row => row[5] === '.'))
  const lastFolderRow = home.rows.map(row => row.includes('F')).lastIndexOf(true)
  const firstIconRow = home.rows.findIndex(row => row.includes('I'))
  assert.equal(firstIconRow - lastFolderRow - 1, 2)
  assert.equal(draft().slots.length, 77)
  const result = await call('arrange_layout', { style: 'folders_only' })
  assert.deepEqual(result.itemsPerPage, [9, 11])
  assert.equal(result.home.foldersOnly, true)
  assert.ok(draft().slots.indexOf('widget:clock') >= 77)
  checkDraft(createCanonicalLayoutSnapshot(draft()), ids)
})
