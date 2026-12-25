import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { setLayoutHistoryPaused } from '../layout-library/layoutLibrary.ts'
import { hydrateLayout, readLayoutStrict, writeLayout } from '../icon-grid/services/layoutStore.ts'
import { organize } from './organizeService.ts'
import { draftSnapshot, selectSavedPlan, toLayoutDraft } from './aiSessionRun.ts'
import { createPiTools } from './piTools.ts'

const icons = ['one', 'two', 'three', 'four'].map(id => ({
  id,
  name: id,
  path: `C:\\Private\\${id}.lnk`,
  target_path: `C:\\Private\\${id}.exe`,
  item_type: 'app',
}))

for (const scope of ['paged', 'scroll']) {
  test(`${scope} CLI and chat share version checks and the real layout writer`, async context => {
    let approved = false
    const prompts = []
    globalThis.window = {
      crypto: globalThis.crypto,
      confirm: prompt => {
        prompts.push(prompt)
        return approved
      },
    }
    setLayoutHistoryPaused(true)
    context.after(() => {
      setLayoutHistoryPaused(false)
      clearMocks()
      delete globalThis.window
    })
    const db = new Map()
    const website = {
      id: 'web',
      name: 'Example',
      path: 'example.url',
      target_path: 'https://example.org/',
      item_type: 'website',
    }
    let created = false
    let writes = 0
    mockIPC((command, args) => {
      if (command === 'ai_memory') return { revision: 0, entries: [] }
      if (command === 'create_icon_entry') {
        assert.equal(args.aiManaged, true)
        assert.equal(args.expectedVersion, 'a'.repeat(64))
        created = true
        return {
          imported_count: 1,
          duplicate_count: 0,
          managed_id: website.id,
          managed_version: 'c'.repeat(64),
          managed_library: 'b'.repeat(64),
        }
      }
      if (command === 'get_icons')
        return args.managedVersions.purpose === 'baseline'
          ? { changed: [], managed_versions: { '': (created ? 'b' : 'a').repeat(64) } }
          : {
              changed: [{ id: website.id, target_path: website.target_path }],
              managed_versions: { web: 'c'.repeat(64) },
            }
      if (command === 'get_layout_payload') return db.get(args.key) ?? null
      if (command === 'set_layout_payload') {
        writes++
        return void db.set(args.key, args.payload)
      }
      throw new Error(command)
    })
    let refreshes = 0
    const current = { launchpadGridViewMode: scope, icons, customNames: {} }
    const previews = []
    const environment = {
      current: () => current,
      showPreview: preview => previews.push(preview),
      currentPreview: id => {
        if (id !== String(previews.length)) throw new Error('预览已取消。')
        return previews.at(-1)
      },
      refresh: () => refreshes++,
      defaultScrollGroupName: index => `Grid ${index}`,
    }
    const run = (action, input = {}) => organize({ action, input }, environment)
    const items = hydrateLayout(icons, null).items
    const slots = ['one', 'two', 'three', ...Array(9).fill(null)]
    await writeLayout(items, slots, ['four'], 12, 4, 'grid', undefined, scope)
    const baseline = await readLayoutStrict(scope)
    const { version } = await run('list')
    assert.equal(JSON.stringify(await run('get')).includes('Private'), false)
    const groups = [{ folder_name: '工具', icon_keys: ['two', 'one'], folder_size: '2x2' }]
    const plan = { version, groups }
    assert.equal((await run('validate', plan)).planId, undefined)
    const { planId } = await run('preview', plan)
    assert.equal(previews.length, 0)
    const previousWrites = writes
    await run('showPreview', plan)
    const preview = previews[0]
    assert.equal(preview.scope, scope)
    const folder = preview.layout.items[0]
    assert.equal(folder.name, '工具')
    assert.deepEqual(folder.children, ['two', 'one'])
    assert.deepEqual(preview.layout.dockKeys, ['four'])
    if (scope === 'scroll') {
      assert.equal(preview.layout.scrollGroupItemsExplicit, true)
      assert.equal(preview.layout.scrollGroups[0].itemIds[0], `folder:${folder.id}`)
    } else {
      assert.equal(preview.layout.slots[0], `folder:${folder.id}`)
    }
    await run('showPreview', {
      version,
      groups: [{ ...groups[0], folder_name: '常用', icon_keys: ['one', 'three'] }],
    })
    assert.equal(previews[1].layout.items[0].name, '常用')
    assert.deepEqual(previews[1].layout.items[0].children, ['one', 'three'])
    await run('showPreview', {
      version,
      groups: [],
      websites: [{ url: 'https://example.org', placement: 'grid', display_name: 'Example' }],
    })
    assert.equal(previews[2].icons.at(-1).name, 'Example')
    assert.equal(created, false)
    assert.equal(current.icons.length, 4)
    assert.equal(writes, previousWrites)
    assert.deepEqual(await readLayoutStrict(scope), baseline)
    assert.equal(refreshes, 0)
    await assert.rejects(run('apply', { planId }), /取消/)
    assert.match(prompts[0], /DesktopGo CLI/)
    assert.match(prompts[0], scope === 'paged' ? /分页/ : /侧栏/)
    assert.match(prompts[0], /文件夹.*工具/)
    assert.match(prompts[0], /图标.*two/)
    assert.doesNotMatch(prompts[0], /Private|\[\]|folder:/)
    assert.deepEqual(await readLayoutStrict(scope), baseline)
    approved = true
    await run('apply', { planId })
    const applied = await readLayoutStrict(scope)
    assert.equal(prompts[1], prompts[0])
    assert.equal(applied.items[0].name, '工具')
    assert.deepEqual(applied.items[0].children, ['two', 'one'])
    assert.deepEqual(applied.dockKeys, ['four'])
    assert.equal(refreshes, 1)
    const writesAfterApply = writes
    const repeated = await run('preview', { version: (await run('list')).version, groups })
    assert.equal(repeated.unchanged, true)
    assert.equal(repeated.planId, undefined)
    assert.equal(writes, writesAfterApply)
    await assert.rejects(run('showPreview', plan), /变更/)
    assert.equal(previews.length, 3)
    await assert.rejects(run('commit', plan), /变更/)
    await run('restore', { planId })
    assert.match(prompts[2], /撤销/)
    assert.match(prompts[2].split('变更后')[0], /文件夹.*工具/)
    const restored = await readLayoutStrict(scope)
    assert.deepEqual(restored.items, baseline.items)
    assert.deepEqual(restored.slots, baseline.slots)
    assert.equal(refreshes, 2)
    await assert.rejects(run('restore', { planId }), /expired/)
    const snapshot = await run('snapshot')
    const agent = createPiTools({
      signal: new AbortController().signal,
      load: async () => snapshot,
    })
    const call = (name, args) => agent.tools.find(tool => tool.name === name).execute(name, args)
    await call('organize_icons', { groups })
    const folderId = `folder:${agent.result().draft.layout.items[0].id}`
    await call('move_folder', { folder: folderId, page: scope === 'paged' ? 2 : 1, position: 2 })
    await call('compact_layout', {})
    const draft = agent.result().draft
    await run('showPreview', { version: draft.version, layout: draft.layout })
    const earlier = draftSnapshot(structuredClone(draft), 'first', '最初方案')
    const latest = previews.at(-1).layout
    assert.equal(scope === 'scroll' ? latest.scrollGroups[0].itemIds[0] : latest.slots[0], folderId)
    assert.deepEqual((await readLayoutStrict(scope)).items, baseline.items)
    latest.items[0].children.reverse()
    if (scope === 'scroll') latest.scrollGroups[0].itemIds = ['three', folderId]
    else latest.slots = ['three', folderId, ...Array(10).fill(null)]
    const visible = await run('snapshot', { previewId: '4' })
    assert.deepEqual(visible.layout.items[0].children, ['one', 'two'])
    assert.equal(visible.previewId, '4')
    assert.deepEqual((await run('snapshot')).layout.items, baseline.items)
    await assert.rejects(run('commit', { version: snapshot.version, previewId: '1' }), /预览已取消/)
    assert.deepEqual((await readLayoutStrict(scope)).items, baseline.items)
    const result = await run('commit', { version: snapshot.version, previewId: '4' })
    assert.deepEqual(result.groups[0].icon_keys, ['one', 'two'])
    const saved = await run('get')
    assert.equal(saved.folders[0].name, '工具')
    assert.deepEqual(saved.folders[0].keys, ['one', 'two'])
    assert.deepEqual(scope === 'scroll' ? saved.grids[0].itemIds : saved.slots.slice(0, 2), [
      'three',
      folderId,
    ])
    assert.equal(refreshes, 3)
    const afterCommit = await run('snapshot')
    assert.deepEqual(result.layout, latest)
    await assert.rejects(run('showPreview', toLayoutDraft(earlier)), /变更/)
    const selected = selectSavedPlan(earlier, afterCommit)
    assert.equal(selected.layoutVersion, afterCommit.version)
    assert.equal(earlier.layoutVersion, snapshot.version)
    await run('showPreview', toLayoutDraft(selected))
    assert.deepEqual((await run('get')).folders[0].keys, ['one', 'two'])
    assert.deepEqual(previews.at(-1).layout.items[0].children, ['two', 'one'])
    current.icons = icons.slice(1)
    await assert.rejects(run('commit', { version: selected.layoutVersion, previewId: '5' }), /变更/)
    current.icons = icons
    await run('commit', { version: selected.layoutVersion, previewId: '5' })
    assert.deepEqual((await run('get')).folders[0].keys, ['two', 'one'])
    const withSite = await run('snapshot')
    await run('showPreview', {
      version: withSite.version,
      groups: [],
      websites: [{ url: website.target_path, placement: 'grid', display_name: website.name }],
    })
    const { layout, icons: draftIcons } = previews.at(-1)
    const key = draftIcons.at(-1).id
    layout.items = layout.items.filter(item => item.key !== key)
    layout.items[0].children.unshift(key)
    layout.slots = layout.slots.map(item => (item === key ? null : item))
    for (const grid of layout.scrollGroups ?? [])
      grid.itemIds = grid.itemIds.filter(item => item !== key)
    await run('commit', { version: withSite.version, previewId: '6' })
    assert.equal(created, true)
    const committed = await readLayoutStrict(scope)
    assert.deepEqual(committed.items[0].children, ['web', 'two', 'one'])
    assert.equal(JSON.stringify(committed).includes(key), false)
  })

  test(`${scope}: a requested Dock position survives preview, commit and reload`, async context => {
    globalThis.window = { crypto: globalThis.crypto }
    setLayoutHistoryPaused(true)
    context.after(() => {
      setLayoutHistoryPaused(false)
      clearMocks()
      delete globalThis.window
    })
    const db = new Map()
    mockIPC((command, args) => {
      if (command === 'get_layout_payload') return db.get(args.key) ?? null
      if (command === 'set_layout_payload') return void db.set(args.key, args.payload)
      throw new Error(command)
    })
    const current = { launchpadGridViewMode: scope, icons, customNames: {}, dockEnabled: false }
    let preview
    const run = (action, input = {}) =>
      organize(
        { action, input },
        {
          current: () => current,
          showPreview: next => {
            preview = next
          },
          currentPreview: () => preview,
          refresh: () => {},
        }
      )
    const tools = () =>
      createPiTools({
        signal: new AbortController().signal,
        load: () => run('snapshot'),
        pageLimit: 4,
      })
    const pin = agent =>
      agent.tools
        .find(tool => tool.name === 'move_to_dock')
        .execute('pin', { icon_keys: ['i2'], position: 1 })
    const disabled = tools()
    await assert.rejects(pin(disabled), /Dock is disabled/)
    assert.equal(disabled.result().draft, undefined)
    current.dockEnabled = true
    const items = hydrateLayout(icons, null).items
    await writeLayout(
      items,
      ['one', 'two', 'three', null],
      ['four'],
      4,
      2,
      'grid',
      undefined,
      scope
    )
    const agent = tools()
    await pin(agent)
    const { draft } = agent.result()
    await run('showPreview', draft)
    assert.deepEqual(preview.layout.dockKeys, ['two', 'four'])
    assert.deepEqual((await readLayoutStrict(scope)).dockKeys, ['four'])
    await run('commit', { version: draft.version, previewId: 'preview' })
    const saved = await readLayoutStrict(scope)
    assert.deepEqual(saved.dockKeys, ['two', 'four'])
    assert.ok(!saved.slots.includes('two'))
    assert.ok(!saved.scrollGroups?.some(grid => grid.itemIds.includes('two')))
  })
}

test('both the four-zone gutters and a folder-only home survive preview, commit and reload', async context => {
  globalThis.window = { crypto: globalThis.crypto }
  setLayoutHistoryPaused(true)
  context.after(() => {
    setLayoutHistoryPaused(false)
    clearMocks()
    delete globalThis.window
  })
  const db = new Map()
  mockIPC((command, args) => {
    if (command === 'get_layout_payload') return db.get(args.key) ?? null
    if (command === 'set_layout_payload') return void db.set(args.key, args.payload)
    throw new Error(command)
  })
  const catalog = Array.from({ length: 31 }, (_, i) => ({
    ...icons[0],
    id: `key-${i}`,
    name: `App ${i}`,
  }))
  const slots = Array(72).fill(null)
  slots.splice(0, 30, ...catalog.slice(0, 30).map(icon => icon.id))
  await writeLayout(
    hydrateLayout(catalog, null).items,
    slots,
    ['key-30'],
    72,
    12,
    'grid',
    undefined,
    'paged'
  )
  let preview
  const run = (action, input = {}) =>
    organize(
      { action, input },
      {
        current: () => ({ launchpadGridViewMode: 'paged', icons: catalog, customNames: {} }),
        showPreview: next => {
          preview = next
        },
        currentPreview: () => preview,
        refresh: () => {},
      }
    )
  for (const style of ['zones', 'folders_only']) {
    const snapshot = await run('snapshot')
    const state = createPiTools({
      signal: new AbortController().signal,
      load: async () => snapshot,
    })
    const call = async (name, args = {}) =>
      (await state.tools.find(t => t.name === name).execute(name, args)).details
    if (style === 'zones')
      await call('organize_icons', {
        groups: Array.from({ length: 9 }, (_, i) => ({
          folder_name: `分类${i}`,
          icon_keys: [`i${i * 2 + 1}`, `i${i * 2 + 2}`],
        })),
      })
    const result = await call('arrange_layout', { style })
    const draft = state.result().draft
    await run('showPreview', draft)
    assert.deepEqual(preview.layout.slots, draft.layout.slots)
    assert.deepEqual((await readLayoutStrict('paged')).slots, snapshot.layout.slots)
    await run('commit', { version: draft.version, previewId: 'preview' })
    const saved = await readLayoutStrict('paged')
    assert.deepEqual(saved.slots, draft.layout.slots)
    assert.deepEqual(saved.dockKeys, ['key-30'])
    assert.equal(result.home.foldersOnly, style === 'folders_only')
    assert.equal(result.home.icons, style === 'folders_only' ? 0 : 12)
  }
})
