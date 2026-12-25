import test from 'node:test'
import assert from 'node:assert/strict'
import { createPiTools } from './piTools.ts'
import { checkDraft, compactCardLayout, draftGroups, editCardLayout } from './draftLayout.ts'
import { createCanonicalLayoutSnapshot } from '../icon-grid/domain/canonicalLayout.ts'
import { validatePersistedLayout } from '../icon-grid/domain/layoutValidation.ts'
import { createAiReplyStream } from './aiReplyStream.ts'
import { executePiAgent } from './piAgent.ts'
import {
  createModels,
  fauxAssistantMessage,
  fauxToolCall,
  fauxProvider,
} from '@earendil-works/pi-ai'

function draftTools(snapshot) {
  const saved = []
  let reads = 0
  const tools = createPiTools({
    signal: new AbortController().signal,
    load: async () => {
      reads++
      return snapshot
    },
    checkpoint: async draft => saved.push(draft),
  })
  const call = async (name, args = {}) =>
    (await tools.tools.find(tool => tool.name === name).execute(name, args)).details
  return { tools, call, saved, snapshot, reads: () => reads }
}

function fixture(scope = 'paged') {
  const icons = Array.from({ length: 8 }, (_, i) => ({
    key: `long-uuid-${i}`,
    name: `App ${i}`,
    category: i === 6 ? 'Games' : 'Dev',
  }))
  const ids = icons.map(icon => icon.key)
  const folder = {
    type: 'folder',
    name: 'Tools',
    children: [ids[1], ids[0], ids[3]],
    id: 'work',
    size: '1x1',
  }
  const outer = ['folder:work', ids[2], ids[4], ids[5], ids[6]]
  const layout = {
    items: [
      folder,
      ...ids.filter(id => !folder.children.includes(id)).map(key => ({ type: 'icon', key })),
    ],
    slots: [outer[0], null, outer[1], outer[2], outer[3], outer[4], null, null],
    columns: 2,
    pageSize: 4,
    dockKeys: [ids[7]],
    scrollGroups:
      scope === 'scroll'
        ? [
            { id: 'first', name: 'First', icon: 'apps', itemIds: outer.slice(0, 3) },
            { id: 'next', name: 'Next', icon: 'apps', itemIds: outer.slice(3) },
          ]
        : undefined,
  }
  const snapshot = {
    icons,
    layout,
    version: 'v',
    scope,
    dock: layout.dockKeys,
    preferences: 'Keep Dock',
  }
  return { ...draftTools(snapshot), ids, layout }
}

test('five paged batches fill from page one and reuse categories across cursor boundaries', async () => {
  const icons = Array.from({ length: 41 }, (_, i) => ({ key: `app-${i}`, name: `App ${i}` }))
  const ids = icons.map(icon => icon.key)
  const layout = {
    items: ids.map(key => ({ type: 'icon', key })),
    slots: ids.slice(0, 40),
    columns: 4,
    pageSize: 8,
    dockKeys: [ids[40]],
  }
  const { call, saved } = draftTools({
    icons,
    layout,
    scope: 'paged',
    version: 'v',
    dock: layout.dockKeys,
  })
  for (const [i, name] of ['Dev', 'Work', 'Games', '  ＷＯＲＫ ', 'Media'].entries()) {
    const page = await call('icons_list', { cursor: i * 8, limit: 8 })
    await call('organize_icons', {
      groups: [
        {
          folder_name: name,
          folder_size: '2x2',
          icon_keys: page.icons.slice(1).map(icon => icon.key),
        },
      ],
    })
    checkDraft(saved[i].layout, ids)
  }
  const { folders, itemsPerPage } = await call('get_layout')
  assert.deepEqual(itemsPerPage, [2, 2, 5])
  const work = folders.find(folder => folder.name === 'Work')
  assert.equal(work.count, 14)
  assert.equal(work.id, `folder:${saved[1].layout.items.find(item => item.name === 'Work').id}`)
  const final = saved.at(-1).layout
  const names = new Map(folders.map(f => [f.id, f.name]))
  assert.deepEqual(
    final.slots.filter(Boolean).map(id => names.get(id) ?? id),
    ['Dev', 'Work', 'Games', 'Media', ids[0], ids[8], ids[16], ids[24], ids[32]]
  )
  assert.deepEqual(final.dockKeys, layout.dockKeys)
  assert.equal(final.coordinates.flatMap(entry => entry.cells).length, 21)
  // Smart layout balances the last five shortcuts 3+2. Compact mode is still
  // available and fills the same two rows 4+1 without changing membership.
  assert.deepEqual(final.slots.slice(-8), [
    ids[0],
    ids[8],
    ids[16],
    null,
    ids[24],
    ids[32],
    null,
    null,
  ])
  const compact = compactCardLayout(final)
  assert.deepEqual(compact.slots.slice(-8), [
    ids[0],
    ids[8],
    ids[16],
    ids[24],
    ids[32],
    null,
    null,
    null,
  ])
  assert.deepEqual(compactCardLayout(compact).slots, compact.slots)
  assert.deepEqual(layout.slots, ids.slice(0, 40))
})

test('an old sparse draft compacts whole folders and fills narrow gaps around large items', async () => {
  const { layout, snapshot, ids } = fixture()
  layout.columns = 3
  layout.pageSize = 6
  layout.items[0].size = '2x2'
  layout.items.push({
    type: 'widget',
    id: 'clock',
    label: 'Clock',
    provider: 'time',
    spanX: 2,
    spanY: 1,
  })
  layout.slots = Array(30).fill(null)
  for (const [i, id] of [ids[6], 'widget:clock', ids[4], ids[2], 'folder:work'].entries())
    layout.slots[i * 6] = id
  layout.slots[19] = ids[5]
  const { call, saved } = draftTools({ ...snapshot, previewId: 'active', previewRevision: 4 })
  const before = structuredClone(layout)
  const result = await call('compact_layout')
  assert.deepEqual(result.itemsPerPage, [3, 3])
  const draft = saved[0]
  assert.deepEqual(draft.sourcePreview, { id: 'active', revision: 4 })
  assert.deepEqual(draft.layout.slots, [
    'folder:work',
    null,
    ids[6],
    null,
    null,
    ids[4],
    'widget:clock',
    null,
    ids[2],
    ids[5],
    null,
    null,
  ])
  assert.deepEqual(draft.layout.items[0], before.items[0])
  assert.deepEqual(draft.layout.dockKeys, before.dockKeys)
  assert.deepEqual(compactCardLayout(layout), draft.layout)
  assert.deepEqual(layout, before)
  checkDraft(createCanonicalLayoutSnapshot(draft.layout), ids)
})

for (const scope of ['paged', 'scroll']) {
  test(`${scope}: grouping excludes the Dock and its folder contents even when checking every icon`, async () => {
    const { call, saved, layout, ids } = fixture(scope)
    layout.dockKeys.push('folder:work')
    layout.slots[0] = null
    layout.scrollGroups?.[0].itemIds.shift()
    const initial = await call('get_layout')
    assert.equal(initial.ungroupedOnGrid, 4)
    assert.equal(initial.folders[0].dock, true)
    const { icons } = await call('icons_list')
    assert.deepEqual(
      icons.filter(icon => icon.dock).map(icon => icon.key),
      ['i1', 'i2', 'i4', 'i8']
    )

    const group = (folder_name, icon_keys) =>
      call('organize_icons', { groups: [{ folder_name, icon_keys }] })
    await assert.rejects(group('Music', ['i3', 'i8']), /Dock/)
    await assert.rejects(group('Music', ['i3', 'i1']), /Dock/)
    await assert.rejects(group('Tools', ['i3', 'i5']), /Dock/)
    assert.equal(saved.length, 0)

    const organized = await group('Music', ['i3', 'i5', 'i6', 'i7'])
    assert.equal(organized.ungroupedOnGrid, 0)
    assert.equal((await call('get_layout')).ungroupedOnGrid, 0)
    assert.deepEqual(saved[0].layout.dockKeys, [ids[7], 'folder:work'])
    assert.deepEqual(
      saved[0].layout.items.find(item => item.id === 'work').children,
      layout.items[0].children
    )
    await assert.rejects(call('dissolve_folder', { folder: 'folder:work' }), /Dock/)
    assert.equal(saved.length, 1)
    checkDraft(saved[0].layout, ids)
  })

  test(`${scope}: move intact folders between pages and merge only the selected duplicates`, async () => {
    const { call, saved, ids, layout } = fixture(scope)
    await call('create_folder', { folder_name: 'Music', icon_keys: ['i6', 'i7'] })
    const music = (await call('get_layout')).folders.find(f => f.name === 'Music')
    assert.equal(music.page, scope === 'paged' ? 1 : 2)
    await call('move_folder', { folder: music.id, page: scope === 'paged' ? 2 : 1, position: 1 })
    const moved = saved.at(-1).layout
    assert.equal(scope === 'paged' ? moved.slots[4] : moved.scrollGroups[0].itemIds[0], music.id)
    assert.deepEqual(moved.items.find(item => item.name === 'Music').children, [ids[5], ids[6]])
    assert.deepEqual(moved.dockKeys, layout.dockKeys)
    assert.equal(moved.slots[2], ids[2])
    await assert.rejects(call('move_folder', { folder: music.id, page: 999 }), /Invalid|Unknown/)
    await assert.rejects(
      call('move_folder', { folder: music.id, page: 1, position: 11 }),
      /Invalid/
    )
    assert.equal(saved.length, 2)

    const old = structuredClone(moved)
    old.items
      .filter(item => item.type === 'folder')
      .forEach(f => {
        f.name = '新文件夹'
      })
    const repair = draftTools({ ...fixture(scope).snapshot, layout: old })
    const { folders } = await repair.call('get_layout')
    assert.ok(folders.every(f => f.duplicateName && f.placeholder))
    const members = await repair.call('search_icons', { query: music.id })
    assert.deepEqual(
      members.icons.map(i => i.folderId),
      [music.id, music.id]
    )
    await assert.rejects(repair.call('move_folder', { folder: '新文件夹', page: 1 }), /folder ID/)
    await assert.rejects(
      repair.call('merge_folders', { target: music.id, sources: [music.id] }),
      /distinct/
    )
    assert.equal(repair.saved.length, 0)
    await repair.call('compact_layout')
    assert.equal((await repair.call('get_layout')).folders.length, 2)
    await repair.call('rename_folder', { folder: 'folder:work', name: '音频工具' })
    await repair.call('merge_folders', { target: 'folder:work', sources: [music.id] })
    const merged = repair.saved.at(-1).layout
    assert.equal(draftGroups(merged).length, 1)
    assert.deepEqual(merged.items.find(item => item.id === 'work').children, [
      ids[1],
      ids[0],
      ids[3],
      ids[5],
      ids[6],
    ])
    assert.ok(!merged.slots.includes(music.id))
    assert.ok(!merged.scrollGroups?.some(grid => grid.itemIds.includes(music.id)))
    checkDraft(createCanonicalLayoutSnapshot(merged), ids)
  })

  test(`${scope}: focused edits keep manual membership, unrelated positions and one snapshot`, async () => {
    const { call, ids, saved, layout, reads } = fixture(scope)
    assert.equal(reads(), 0)
    const found = await call('search_icons', { query: 'games' })
    assert.equal(found.icons[0].key, 'i7')
    assert.ok(!JSON.stringify(found).includes('long-uuid'))
    assert.equal((await call('get_current_draft')).icons[0].folder, 'Tools')
    assert.equal((await call('get_user_preferences')).preferences, 'Keep Dock')
    await call('rename_folder', { folder: 'Tools', name: 'Dev' })
    assert.deepEqual(saved[0].layout.slots, layout.slots)
    await call('move_icons', {
      destination: 'folder',
      folder: 'Dev',
      icon_keys: ['i7'],
      position: 2,
    })
    assert.deepEqual(draftGroups(saved.at(-1).layout)[0].icon_keys, [
      ids[1],
      ids[6],
      ids[0],
      ids[3],
    ])
    await call('move_to_dock', { icon_keys: ['i7'], position: 1 })
    assert.deepEqual(saved.at(-1).layout.dockKeys, [ids[6], ids[7]])
    await call('move_to_page', { page: 2, position: 2, icon_keys: ['i7'] })
    const edited = saved.at(-1).layout
    assert.equal(scope === 'paged' ? edited.slots[5] : edited.scrollGroups[1].itemIds[1], ids[6])
    assert.deepEqual(edited.dockKeys, layout.dockKeys)
    assert.equal(edited.slots[2], ids[2])
    assert.equal(layout.items[0].name, 'Tools')
    assert.equal(reads(), 1)
    await call('resize_folder', { folder: 'Dev', size: '2x1' })
    assert.equal((await call('get_layout')).folders[0].size, '2x1')
    await call('update_group', { folder: 'Dev', icon_keys: ['i1', 'i5'] })
    assert.deepEqual(draftGroups(saved.at(-1).layout)[0].icon_keys, [ids[0], ids[4]])
    await call('dissolve_folder', { folder: 'Dev' })
    assert.equal(draftGroups(saved.at(-1).layout).length, 0)
    assert.equal((await call('validate_layout')).ok, true)
    for (const draft of saved) {
      checkDraft(draft.layout, ids)
      const validation = validatePersistedLayout(createCanonicalLayoutSnapshot(draft.layout))
      assert.equal(validation.valid, true, JSON.stringify(validation.issues))
    }
  })
}

test('same-name batches reuse an existing folder, including single additions; replace starts from the baseline', async () => {
  const { call, saved, ids } = fixture()
  for (const name of ['新文件夹', 'New Folder (2)', '未命名分组']) {
    await assert.rejects(
      call('create_folder', { folder_name: name, icon_keys: ['i3', 'i7'] }),
      /descriptive/
    )
  }
  await assert.rejects(
    call('organize_icons', { groups: [{ folder_name: 'Music', icon_keys: ['i7'] }] }),
    /two icon/
  )
  assert.equal(saved.length, 0)
  await call('organize_icons', {
    groups: [
      { folder_name: 'tools', icon_keys: ['i3'] },
      { folder_name: ' Tools ', icon_keys: ['i5'] },
    ],
  })
  await call('organize_icons', { groups: [{ folder_name: 'Tools', icon_keys: ['i7'] }] })
  const tools = saved.at(-1).layout.items.find(item => item.id === 'work')
  assert.deepEqual(tools.children, [ids[1], ids[0], ids[3], ids[2], ids[4], ids[6]])
  await assert.rejects(
    call('organize_icons', { groups: [{ folder_name: 'Tools', icon_keys: ['i7'] }] }),
    /Duplicate icon/
  )
  await call('organize_icons', {
    mode: 'replace',
    groups: [{ folder_name: 'Music', icon_keys: ['i3', 'i7'] }],
  })
  assert.equal(saved.length, 3)
  assert.deepEqual(saved.at(-1).layout.items.find(item => item.id === 'work').children, [
    ids[1],
    ids[0],
    ids[3],
  ])
})

test('bulk scroll organization keeps named sections while putting new folders first in batch order', async () => {
  const { call, saved, ids, layout } = fixture('scroll')
  await call('organize_icons', { groups: [{ folder_name: 'Music', icon_keys: ['i3', 'i5'] }] })
  assert.deepEqual(saved[0].layout.scrollGroups[1], layout.scrollGroups[1])
  await call('organize_icons', { groups: [{ folder_name: 'Games', icon_keys: ['i6', 'i7'] }] })
  const byName = new Map((await call('get_layout')).folders.map(f => [f.name, f.id]))
  const final = saved.at(-1).layout
  assert.deepEqual(final.scrollGroups[0].itemIds, ['folder:work', byName.get('Music')])
  assert.deepEqual(final.scrollGroups[1], {
    ...layout.scrollGroups[1],
    itemIds: [byName.get('Games')],
  })
  checkDraft(createCanonicalLayoutSnapshot(final), ids)
})

test('whole-folder moves prefer free space and reject footprints that cross the page edge', async () => {
  const { layout, ids, call, saved } = fixture()
  layout.columns = 4
  layout.pageSize = 8
  layout.items[0].size = '2x2'
  layout.slots = [
    ids[2],
    null,
    null,
    ids[4],
    ids[5],
    null,
    null,
    ids[6],
    'folder:work',
    ...Array(7).fill(null),
  ]
  await assert.rejects(
    call('move_folder', { folder: 'folder:work', page: 1, position: 4 }),
    /unavailable/
  )
  await call('move_folder', { folder: 'Tools', page: 1 })
  assert.equal(saved.length, 1)
  assert.deepEqual(saved[0].layout.slots, [
    ids[2],
    'folder:work',
    null,
    ids[4],
    ids[5],
    null,
    null,
    ids[6],
  ])
  assert.deepEqual(saved[0].layout.items[0], layout.items[0])
})

test('folder lookups match full IDs and ambiguous category edits cannot replace a checkpoint', async () => {
  const { layout, ids, call, saved } = fixture()
  layout.items = [
    layout.items[0],
    { ...layout.items[0], id: 'work-2', children: [ids[4], ids[5]] },
    ...layout.items.filter(item => [ids[2], ids[6], ids[7]].includes(item.key)),
  ]
  layout.slots = ['folder:work', 'folder:work-2', ids[2], ids[6]]
  assert.deepEqual(
    (await call('search_icons', { query: 'folder:work' })).icons.map(i => i.key),
    ['i1', 'i2', 'i4']
  )
  await assert.rejects(
    call('organize_icons', { groups: [{ folder_name: 'tools', icon_keys: ['i3', 'i7'] }] }),
    /Multiple folders/
  )
  await call('rename_folder', { folder: 'folder:work-2', name: 'Music' })
  await assert.rejects(call('rename_folder', { folder: 'Music', name: 'Tools' }), /already exists/)
  await assert.rejects(call('rename_folder', { folder: 'Music', name: '新文件夹' }), /descriptive/)
  assert.equal(saved.length, 1)
  await call('organize_icons', {
    groups: [
      { folder_name: 'Music', icon_keys: ['i1'] },
      { folder_name: 'Tools', icon_keys: ['i6'] },
    ],
  })
  const final = saved.at(-1).layout
  assert.deepEqual(final.items.find(item => item.id === 'work').children, [ids[1], ids[3], ids[5]])
  assert.deepEqual(final.items.find(item => item.id === 'work-2').children, [ids[4], ids[0]])
  checkDraft(final, ids)
})

test('bad moves cannot replace the previous validated checkpoint', async () => {
  const { call, saved, tools } = fixture()
  await call('create_folder', { folder_name: 'games', icon_keys: ['i3', 'i7'] })
  const previous = structuredClone(saved[0])
  await assert.rejects(call('move_to_dock', { icon_keys: ['i1', 'i1'] }), /distinct/)
  await assert.rejects(call('move_to_page', { icon_keys: ['i1'], page: 99999999 }), /Invalid/)
  await assert.rejects(call('rename_folder', { folder: 'missing', name: 'oops' }), /folder/)
  await assert.rejects(call('update_group', { folder: 'games', icon_keys: ['i4'] }), /two icons/)
  assert.equal(saved.length, 1)
  assert.deepEqual(tools.result().draft, previous)
})

test('card changes preserve a manually dragged icon and dock placement', () => {
  const { layout, ids } = fixture()
  const result = editCardLayout(
    layout,
    [{ id: 'group' }],
    [{ id: 'group', folderName: 'New', iconKeys: [ids[1], ids[0], ids[3]] }]
  )
  assert.equal(result.items[0].name, 'New')
  assert.deepEqual(result.items[0].children, layout.items[0].children)
  assert.deepEqual(result.slots, layout.slots)
  assert.deepEqual(result.dockKeys, layout.dockKeys)
})

test('large website drafts remain editable and still reject duplicates', async () => {
  const { call, tools } = fixture()
  for (let i = 0; i < 12; i++)
    await call('add_website_icon', { url: `https://example.org/${i}`, placement: 'grid' })
  const draft = tools.result().draft
  assert.equal(draft.websites.length, 12)
  await assert.rejects(
    call('add_website_icon', { url: 'https://example.org/0' }),
    /Duplicate website/
  )
})

test('oversized reads return a cursor instead of failing the tool call', async () => {
  const many = {
    scope: 'paged',
    version: 'v',
    dock: [],
    icons: Array.from({ length: 300 }, (_, i) => ({ name: `App ${i}`, key: `id-${i}` })),
  }
  const { tools: readers } = createPiTools({
    signal: new AbortController().signal,
    load: async () => many,
    pageLimit: 20,
  })
  const list = readers.find(tool => tool.name === 'icons_list')
  const page = await list.execute('list', { limit: 500 })
  assert.equal(page.details.nextCursor, 20)
  assert.equal(page.details.icons.length, 20)
})

test('stopping after checkpoint keeps the validated draft without another model call', async () => {
  const controller = new AbortController()
  const provider = fauxProvider()
  const models = createModels()
  models.setProvider(provider.provider)
  provider.setResponses([
    fauxAssistantMessage([fauxToolCall('rename_folder', { folder: 'Tools', name: 'Dev' })], {
      stopReason: 'toolUse',
    }),
    fauxAssistantMessage('unexpected'),
  ])
  const stream = createAiReplyStream(() => {})
  const result = await executePiAgent({
    requestId: 'stop',
    model: provider.getModel(),
    streamFn: models.streamSimple.bind(models),
    config: { reasoningEffort: 'none' },
    messages: [{ role: 'user', content: 'edit' }],
    snapshot: fixture().snapshot,
    signal: controller.signal,
    emit: stream.push,
    checkpoint: async () => controller.abort(new Error('stopped')),
  })
  assert.equal(result.draft.layout.items[0].name, 'Dev')
  assert.match(result.warning, /stopped/)
  assert.equal(provider.state.callCount, 1)
})
