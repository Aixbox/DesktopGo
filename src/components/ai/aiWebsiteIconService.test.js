import assert from 'node:assert/strict'
import test from 'node:test'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { setLayoutHistoryPaused } from '../layout-library/layoutLibrary.ts'
import {
  LAYOUT_KEY,
  SCROLL_LAYOUT_KEY,
  readLayoutStrict,
  writePersistedLayout,
} from '../icon-grid/services/layoutStore.ts'
import { organize } from './organizeService.ts'
import { normalizeAddition } from './aiWebsiteIconService.ts'

const token = n => n.toString(16).padStart(64, '0')
const sites = [
  { url: 'https://WWW.Example.org', display_name: '', placement: 'grid' },
  { url: 'https://second.example.org/path', display_name: '  Two  ', placement: 'dock' },
]
async function fixture(t, options = {}) {
  const records = new Map(),
    db = new Map(),
    calls = [],
    prompts = []
  let preview
  const library = { version: token(1) }
  const icons = [
    { id: 'initial', item_type: 'app', name: 'Initial', path: '', target_path: '' },
    ...(options.icons ?? []),
  ]
  const state = { launchpadGridViewMode: 'paged', icons, customNames: {} }
  globalThis.window = {
    crypto: globalThis.crypto,
    confirm: async text => {
      prompts.push(text)
      options.duringApproval?.(library)
      return true
    },
  }
  const fetch = globalThis.fetch
  globalThis.fetch = async () => {
    calls.push(['network'])
    throw new Error('no network')
  }
  setLayoutHistoryPaused(true)
  t.after(() => {
    clearMocks()
    delete globalThis.window
    globalThis.fetch = fetch
    setLayoutHistoryPaused(false)
  })
  mockIPC(async (command, args) => {
    calls.push([command, args])
    if (command === 'get_layout_payload') return db.get(args.key) ?? null
    if (command === 'set_layout_payload') {
      if (options.failSave && args.key.endsWith('plans.v1')) throw new Error('storage offline')
      db.set(args.key, args.payload)
      return
    }
    if (command === 'get_icons') {
      const { purpose, id, field } = args.managedVersions
      if (options.noGuard) return { changed: [] }
      if (purpose === 'baseline') return { changed: [], managed_versions: { '': library.version } }
      const record = records.get(id)
      if (!record) return { managed_versions: {}, changed: [] }
      if (purpose === 'check') {
        assert.equal(field, 'websiteAdd')
        options.duringReadback?.(record, library, state)
      }
      return {
        managed_versions: { [id]: record.version },
        changed: purpose === 'check' ? [{ id, target_path: record.url }] : [],
      }
    }
    if (command === 'create_icon_entry') {
      assert.equal(args.aiManaged, true)
      assert.equal(args.expectedVersion, library.version)
      if (records.size && options.duplicate) return { imported_count: 0, duplicate_count: 1 }
      const n = records.size + 1,
        id = `new-${n}`
      const entry = { version: token(100 + n), url: args.input.targetPath }
      records.set(id, entry)
      library.version = token(n + 1)
      await options.created?.(id, records, library)
      if (options.ambiguous) throw new Error('lost reply')
      return {
        imported_count: 1,
        duplicate_count: 0,
        managed_id: options.wrongId ?? id,
        managed_version: entry.version,
        managed_library: library.version,
      }
    }
    if (command === 'delete_icons') {
      const id = args.targets[0].id
      if (options.deleteConflict) records.get(id).version = token(777)
      if (args.expectedVersion !== records.get(id)?.version) throw new Error('entry-conflict')
      if (!args.preserveSourceFiles || args.aiManaged !== true || args.targets.length !== 1)
        throw new Error('unsafe')
      if (!options.removeFailed) records.delete(id)
      return 1
    }
    throw new Error(command)
  })
  const env = {
    current: () => state,
    showPreview: value => {
      preview = value
    },
    currentPreview: () => preview,
    refresh: () => {},
    defaultScrollGroupName: () => '',
  }
  const run = (action, input = {}) => organize({ action, input }, env)
  await writePersistedLayout(
    {
      items: icons.map(({ id: key }) => ({ type: 'icon', key })),
      slots: [...icons.map(i => i.id), null, null],
      columns: 2,
      pageSize: 4,
      geometryKey: crypto.randomUUID(),
      dockKeys: [],
    },
    'paged',
    0,
    false
  )
  if (!options.newScroll && !options.missingScroll) db.set(SCROLL_LAYOUT_KEY, db.get(LAYOUT_KEY))
  const { version } = await run('list')
  const show = websites => run('showPreview', { version, groups: [], websites })
  const commit = () => run('commit', { version, previewId: 'p' })
  const commands = name => calls.filter(([command]) => command === name).map(([, args]) => args)
  t.after(() => {
    assert.deepEqual(commands('network'), [])
    assert.deepEqual(commands('extract_website_icon'), [])
    assert.ok(
      calls.every(([n]) =>
        [
          'get_layout_payload',
          'set_layout_payload',
          'get_icons',
          'create_icon_entry',
          'delete_icons',
        ].includes(n)
      )
    )
    assert.ok(commands('get_icons').every(args => args.managedVersions))
  })
  return { records, library, commands, show, commit, prompts }
}

test('reject non-web schemes, userinfo and malformed addresses without echoing credentials', () => {
  for (const url of [
    'javascript:alert(1)',
    'file:///C:/work',
    'data:text/plain,Hello',
    'https://user:' + 'private' + '@example.org',
    'https://@example.org',
    'https://user%40name@example.org',
    'https://a\\b',
    'https:///example.org',
    'https://a\nb',
  ]) {
    assert.throws(
      () => normalizeAddition({ ...sites[0], url }),
      e => !e.message.includes('private') && /无效/.test(e.message)
    )
  }
})

test('asynchronous L3 approval creates only local entries, chains locked library versions and replaces temporary IDs once per normalized URL', async t => {
  const { commands, show, commit, prompts } = await fixture(t)
  await show([...sites, { ...sites[0], url: 'https://www.example.org/' }])
  const result = await commit()
  assert.equal(result.ok, true)
  assert.equal(prompts.length, 1)
  const creates = commands('create_icon_entry')
  assert.deepEqual(
    creates.map(c => c.expectedVersion),
    [token(1), token(2)]
  )
  assert.deepEqual(
    creates.map(c => c.input.displayName),
    ['example.org', 'Two']
  )
  assert.deepEqual(
    creates.map(c => c.input.targetPath),
    ['https://www.example.org/', sites[1].url]
  )
  for (const { input } of creates) {
    assert.equal(input.moveSourceFile, false)
    assert.equal(input.websiteIconBase64, '')
    assert.equal(input.generatedIconBase64, '')
  }
  const saved = await readLayoutStrict('paged')
  assert.equal(saved.dockKeys[0], 'new-2')
  assert.ok(saved.items.some(i => i.key === 'new-1'))
  assert.doesNotMatch(JSON.stringify(saved), /preview-website-/)
})

test('known website reused without creation and never included in rollback', async t => {
  const existing = {
    id: 'prior',
    name: 'One',
    path: 'one.url',
    target_path: 'https://www.example.org/',
    item_type: 'website',
  }
  const { commands, show, commit } = await fixture(t, { icons: [existing], failSave: true })
  await show(sites)
  await assert.rejects(commit())
  assert.equal(commands('create_icon_entry').length, 1)
  assert.deepEqual(commands('delete_icons'), [
    {
      aiManaged: true,
      expectedVersion: token(101),
      rollbackLayouts: commands('delete_icons')[0].rollbackLayouts,
      preserveSourceFiles: true,
      targets: [{ id: 'new-1' }],
    },
  ])
})

test('failed layout commit rolls back only verified receipts in reverse order and verifies absence', async t => {
  const { records, commands, show, commit } = await fixture(t, { failSave: true })
  await show(sites)
  await assert.rejects(commit())
  assert.deepEqual(
    commands('delete_icons').map(c => c.targets[0].id),
    ['new-2', 'new-1']
  )
  assert.ok(
    commands('delete_icons').every(
      c =>
        c.preserveSourceFiles &&
        c.aiManaged &&
        c.rollbackLayouts.length === 2 &&
        c.rollbackLayouts.every(s => /^[a-f0-9]{64}$/.test(s))
    )
  )
  assert.equal(commands('get_icons').filter(c => c.managedVersions.purpose === 'version').length, 2)
  assert.equal(records.size, 0)
})

test('concurrent edit between batch items preserves only the edited row and reports its item number', async t => {
  const { records, commands, show, commit } = await fixture(t, {
    created(id, rows) {
      if (id === 'new-2') rows.get('new-1').version = token(999)
    },
    failSave: true,
  })
  await show(sites)
  await assert.rejects(commit(), /逐项核对.*1$/)
  assert.deepEqual([...records.keys()], ['new-1'])
  assert.deepEqual(
    commands('delete_icons').map(c => c.targets[0].id),
    ['new-2']
  )
})

test('a changed library after readback cannot advance the batch to the second item', async t => {
  const { commands, show, commit } = await fixture(t, {
    duringReadback(_, library) {
      library.version = token(999)
    },
  })
  await show(sites)
  await assert.rejects(commit(), /无法核实/)
  assert.equal(commands('create_icon_entry').length, 1)
  assert.equal(commands('delete_icons').length, 1)
})

test('native duplicate without ownership receipt is not adopted or deleted', async t => {
  const { commands, show, commit } = await fixture(t, { duplicate: true })
  await show(sites)
  await assert.rejects(commit(), /无法核实/)
  assert.deepEqual(
    commands('delete_icons').map(c => c.targets[0].id),
    ['new-1']
  )
})
for (const [name, options] of Object.entries({
  'missing managed protocol': { noGuard: true },
  'library changed during confirmation': {
    duringApproval: lib => {
      lib.version = token(9)
    },
  },
}))
  test(`${name} prevents any creation`, async t => {
    const { commands, show, commit } = await fixture(t, options)
    await show(sites)
    await assert.rejects(commit(), /无法核实/)
    assert.deepEqual(commands('create_icon_entry'), [])
    assert.deepEqual(commands('delete_icons'), [])
  })
for (const [name, options] of Object.entries({
  'missing sidebar evidence': { missingScroll: true },
  'ambiguous create': { ambiguous: true },
  'wrong receipt owner': { wrongId: 'initial' },
  'entry edited before rollback': {
    duringReadback: record => {
      record.version = token(777)
    },
  },
  'concurrent target change': {
    duringReadback: record => {
      record.url = 'https://changed.example.org/'
    },
  },
  'other official mode references icon': {
    newScroll: true,
    created: async id =>
      writePersistedLayout(
        {
          items: [{ type: 'icon', key: id }],
          slots: [id],
          dockKeys: [],
          scrollGroups: [{ id: 'home', name: 'Home', icon: 'grid', itemIds: [id] }],
        },
        'scroll',
        0,
        false
      ),
  },
  'active layout now references icon': {
    created: async id => {
      const layout = await readLayoutStrict('paged')
      await writePersistedLayout(
        {
          ...layout,
          items: [...layout.items, { type: 'icon', key: id }],
          dockKeys: [id],
          placements: undefined,
        },
        'paged',
        layout.revision,
        false
      )
    },
  },
  'entry changed under delete lock': { deleteConflict: true },
  'removal not reflected in readback': { removeFailed: true },
}))
  test(`${name}: retain item and require manual inspection, never claim success`, async t => {
    const { records, show, commit, commands } = await fixture(t, { ...options, failSave: true })
    await show([sites[0]])
    await assert.rejects(commit(), /逐项核对.*1/)
    assert.equal(records.size, 1)
    if (!options.deleteConflict && !options.removeFailed)
      assert.equal(commands('delete_icons').length, 0)
  })
