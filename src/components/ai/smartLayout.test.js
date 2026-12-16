import test from 'node:test'
import assert from 'node:assert/strict'
import { createPiTools } from './piTools.ts'
import { frequentShortcuts } from './smartLayout.ts'
import { arrangeCardLayout, checkDraft, compactCardLayout } from './draftLayout.ts'
import { createCanonicalLayoutSnapshot } from '../icon-grid/domain/canonicalLayout.ts'
import { prepareMeasuredPagedLayout } from '../icon-grid/domain/pagedLayoutHydration.ts'
import { hydrateItems } from '../icon-grid/services/layoutStore.ts'

function fixture(count, columns = 6, rows = 4, frequent = [], options = {}) {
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
    ...options,
  })
  const call = async (name, args = {}) =>
    (await state.tools.find(t => t.name === name).execute(name, args)).details
  const draft = () => state.result().draft.layout
  return { call, draft, ids, snapshot, layout }
}

test('a named grid preserves the footprints of old layouts without coordinates on every page', async () => {
  const { layout, ids, snapshot, call } = fixture(10, 6, 3)
  layout.items = [
    { type: 'folder', id: 'work', name: '工作', children: ids.slice(0, 2), size: '2x2' },
    { type: 'folder', id: 'play', name: '娱乐', children: ids.slice(2, 4), size: '1x1' },
    { type: 'widget', id: 'time', provider: 'clock', label: '时钟', spanX: 2, spanY: 1 },
    ...layout.items.slice(4),
  ]
  layout.items[3].size = '1x2'
  layout.slots = Array(54).fill(null)
  layout.slots[0] = 'folder:work'
  layout.slots[2] = 'folder:play'
  layout.slots[5] = ids[4]
  layout.slots[36] = 'widget:time'
  layout.slots.splice(42, 3, ids[5], ids[6], ids[7])
  layout.slots[50] = ids[8]
  layout.dockKeys = [ids[9]]
  snapshot.icons[4].target_leaf = 'private.exe'
  const report = await call('get_layout')
  assert.deepEqual(report.itemsPerPage, [3, 0, 5])
  assert.deepEqual(report.occupiedCells, [7, 0, 6])
  assert.deepEqual(report.home.rows, ['FFF..I', 'FF...I', '......'])
  assert.deepEqual(report.grid.rows, ['f1 f1 f2 . . i5', 'f1 f1 . . . i5', '. . . . . .'])
  assert.deepEqual(report.grid.labels, { f1: '工作', f2: '娱乐', i5: 'App 5' })
  assert.equal(report.folders[1].key, 'f2')
  assert.deepEqual(report.grid.spans, { f1: '2x2', i5: '1x2' })
  assert.deepEqual(report.grid.emptyColumns, [4, 5])
  assert.deepEqual(report.grid.emptyRows, [3])
  assert.deepEqual(report.grid.isolated, ['i5'])
  assert.doesNotMatch(JSON.stringify(report.grid), /app-|private.exe|App 10/)
  assert.deepEqual((await call('get_layout', { page: 2 })).grid.emptyRows, [1, 2, 3])
  const { grid } = await call('get_layout', { page: 3 })
  assert.equal(grid.rows[0], 'w1 w1 . . . .')
  assert.equal(grid.labels.w1, '时钟')
  assert.equal(grid.spans.w1, '2x1')
  await assert.rejects(call('get_layout', { page: 4 }), /Invalid page/)
  await assert.rejects(call('get_layout', { start_row: 0 }), /start_row/)
  const placed = await call('place_items', {
    runs: [
      { page: 3, row: 1, column: 1, keys: ['f1', 'i6', 'i7', 'i8'] },
      { page: 1, row: 1, column: 1, keys: ['w1'] },
    ],
  })
  assert.deepEqual(placed.itemsPerPage, [3, 5])
  assert.equal(placed.grid.page, 2)
  assert.equal(placed.grid.rows[0], 'f1 f1 i6 i7 i8 .')
  assert.deepEqual((await call('get_layout', { page: 2 })).grid, placed.grid)
})

test('free layout can reshape a page atomically without a template or accidental moves', async () => {
  const { layout, call, draft, ids } = fixture(15, 13, 5)
  layout.dockKeys = [ids[14]]
  layout.slots[14] = null
  await call('create_folder', { folder_name: '开发', folder_size: '2x2', icon_keys: ['i1', 'i2'] })
  const initial = await call('get_layout')
  const folder = initial.folders[0]
  const placed = await call('place_items', {
    runs: [
      { page: 1, row: 2, column: 2, keys: [folder.key, 'i3', 'i4', 'i5'] },
      { page: 1, row: 3, column: 4, keys: ['i6', 'i7', 'i8'] },
      { page: 1, row: 2, column: 9, keys: ['i9', 'i10', 'i11'] },
      { page: 1, row: 3, column: 9, keys: ['i12', 'i13', 'i14'] },
    ],
  })
  assert.deepEqual(placed.grid.rows.slice(1, 3), [
    '. f1 f1 i3 i4 i5 . . i9 i10 i11 . .',
    '. f1 f1 i6 i7 i8 . . i12 i13 i14 . .',
  ])
  assert.deepEqual(placed.grid.emptyColumns, [1, 7, 8, 12, 13])
  assert.deepEqual(placed.grid.isolated, [])
  const before = structuredClone(draft())
  const run = (column, ...keys) => ({ page: 1, row: 3, column, keys })
  for (const [runs, message] of [
    [[run(3, 'i3')], /overlaps f1.*row 3, column 3/],
    [[run(7, 'i3'), run(7, 'i4')], /overlaps i3/],
    [[run(7, 'i3'), run(8, 'i3')], /Duplicate grid keys: i3/],
    [[run(7, 'f1', 'f1'), run(2, 'i4', 'i4')], /Duplicate grid keys: f1, i4/],
    [[run(13, 'i3', 'i4')], /does not fit/],
    [[run(13, 'f1')], /does not fit/],
    [[run(0, 'i3')], /Invalid page/],
    [[{ ...run(2, 'f1'), row: 5 }], /does not fit/],
    [[{ ...run(2, 'i3'), page: 3000000 }], /Invalid page/],
    [[run(7, 'i15')], /Unknown grid key/],
    [[run(7, 'i1')], /Unknown grid key/],
    [[run(7, 'w9')], /Unknown grid key/],
  ]) {
    await assert.rejects(call('place_items', { runs }), message)
    assert.deepEqual(draft(), before)
  }
  await call('place_items', { runs: [run(4, 'i7', 'i6')] })
  const expected = [...before.slots]
  expected.splice(29, 2, ids[6], ids[5])
  assert.deepEqual(draft().slots, expected)
  assert.deepEqual(draft().dockKeys, [ids[14]])
  assert.deepEqual(draft().items, before.items)
  checkDraft(createCanonicalLayoutSnapshot(draft()), ids)
  const hydrated = prepareMeasuredPagedLayout({
    layout: draft(),
    items: hydrateItems(
      ids.map(id => ({ id })),
      draft().items
    ),
    slots: draft().slots,
    dockKeys: draft().dockKeys,
    geometry: { key: 'grid', columns: 13, rows: 5 },
  })
  assert.deepEqual(hydrated.slots, expected)
})

test('small model reads keep absolute rows and distinguish an enclosed hole from a gutter', async () => {
  const { call, layout } = fixture(24, 5, 5, [], { pageLimit: 4 })
  layout.slots.splice(12, 0, null)
  layout.slots.pop()
  const { grid } = await call('get_layout')
  const next = await call('get_layout', { start_row: grid.nextRow })
  const center = await call('get_layout', { start_row: next.grid.nextRow })
  assert.equal(center.grid.startRow, 3)
  assert.deepEqual(center.grid.rows, ['i11 i12 . i13 i14'])
  assert.deepEqual(center.grid.holes, [[3, 3]])
  assert.deepEqual(center.grid.isolated, [])
  const placed = await call('place_items', {
    runs: [{ page: 1, row: 3, column: 3, keys: ['i24'] }],
  })
  assert.equal(placed.grid.startRow, 3)
  assert.deepEqual(placed.grid.holes, [])
})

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
  const initial = (await call('get_layout')).home
  assert.deepEqual(initial.rows.slice(0, 3), ['IIIII.', 'FFFF..', 'FFFF..'])
  const zones = (await call('arrange_layout', { style: 'zones' })).home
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
  const { grid } = await call('get_layout', { page: 2 })
  assert.deepEqual(grid.rows, ['i6 i8 i5 i7'])
  await assert.rejects(call('place_items', { runs: [] }), /Scroll grids/)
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
  await call('organize_icons', { groups: nineFolders() })
  const report = await call('arrange_layout', { style: 'zones' })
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
  await call('organize_icons', { groups })
  const { home } = await call('arrange_layout', { style: 'zones' })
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
