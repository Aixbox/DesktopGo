import assert from 'node:assert/strict'
import test from 'node:test'
import { fauxToolCall, fauxAssistantMessage as reply } from '@earendil-works/pi-ai'
import { desktopEntries } from '../resources/entries/service.ts'
import { runEntryBatch } from '../resources/entries/review.ts'
import { parseResourceEntry } from './resourceEntry.ts'

const stamp = 'a'.repeat(64)
const selected = {
  kind: 'resources',
  source: 'library',
  containerId: null,
  layoutMode: 'scroll',
  selectedIds: ['steam'],
  libraryVersion: stamp,
}
const next = () => new Promise(setImmediate)
export function resourceFixture(t, icons) {
  const versions = new Map(),
    data = new Map(),
    receipts = new Map()
  const local = globalThis.localStorage
  if (!navigator.locks) {
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: { request: async (...args) => args.at(-1)({}) },
    })
    t.after(() => {
      delete navigator.locks
    })
  }
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: k => data.get(k) ?? null,
      setItem: (k, v) => data.set(k, v),
      removeItem: k => data.delete(k),
    },
  })
  t.after(() => {
    if (local)
      Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true })
    else delete globalThis.localStorage
  })
  t.mock.method(desktopEntries, 'receipt', async (key, value) => {
    if (value === null) receipts.delete(key)
    else if (value) receipts.set(key, structuredClone(value))
    else return structuredClone(receipts.get(key))
  })
  return {
    preview: false,
    stamp,
    versions,
    scans: [],
    writes: [],
    receipts,
    invoke(cmd, a) {
      const { scope, id, payload } = a
      if (cmd === 'list_layout_versions')
        return [...versions.values()]
          .filter(v => v.scope === scope)
          .map(({ payload, ...meta }) => meta)
      if (cmd === 'get_layout_version') return structuredClone(versions.get(id) ?? null)
      if (cmd === 'save_layout_version') {
        const row = {
          id: `v${versions.size}`,
          scope,
          name: a.name,
          kind: a.kind,
          revision: 0,
          createdAt: 1,
          payload: payload.raw ?? payload,
        }
        versions.set(row.id, row)
        return row
      }
      if (cmd === 'delete_layout_version') {
        assert.equal(versions.get(id).revision, a.expected.revision)
        versions.delete(id)
        return
      }
      if (cmd === 'get_icons') {
        const { purpose, id } = a.managedVersions
        if (purpose === 'baseline') return { changed: [], managed_versions: { '': this.stamp } }
        const icon = icons.find(i => i.id === id)
        return {
          managed_versions: icon ? { [id]: this.stamp } : {},
          changed:
            purpose === 'version' || !icon ? [] : [{ ...icon, icon_base64: '', origin: 'import' }],
        }
      }
      if (cmd === 'get_icon_manager_items')
        return icons
          .filter(i => a.auditIds.includes(i.id))
          .map(i => ({ ...i, launch_arguments: '', working_directory: '', hidden: false }))
      if (cmd === 'scan_invalid_icons') {
        this.scans.push(a.auditIds)
        return a.auditIds.map(id => ({ id, reason: 'target_missing', hidden: false }))
      }
      if (['update_icon_entry', 'create_icon_entry', 'delete_icons'].includes(cmd)) {
        assert.equal(a.aiManaged, true)
        assert.equal(a.expectedVersion, this.stamp)
        this.writes.push(cmd)
        this.stamp = String(this.writes.length).repeat(64)
        if (cmd === 'delete_icons') {
          assert.equal(a.preserveSourceFiles, true)
          icons.splice(
            icons.findIndex(i => i.id === a.targets[0].id),
            1
          )
          return 1
        }
        if (cmd === 'create_icon_entry') {
          assert.equal(a.input.moveSourceFile, false)
          const id = `import${this.writes.length}`
          icons.push({
            id,
            name: a.input.displayName,
            path: a.input.targetPath,
            target_path: 'app.exe',
            item_type: 'shortcut',
          })
          return {
            managed_id: id,
            managed_version: this.stamp,
            managed_library: this.stamp,
            duplicate_count: 0,
          }
        }
        icons.find(i => i.id === a.input.id).name = a.input.displayName
        return this.stamp
      }
      if (cmd === 'plugin:event|emit_to') return
      throw Error(cmd)
    },
  }
}
async function approveEntry(f, direction = 'submit', allow = true) {
  const { chat } = f
  const dialog = chat.get().services.confirmation
  let shown = false
  const stop = dialog.subscribe(() => {
    const review = dialog.read()
    if (review) {
      shown = true
      dialog.decide(review, allow, { isTrusted: true })
    }
  })
  await chat.review(direction)
  const p = chat.get().plan
  await chat.confirm(p, p.confirmations)
  stop()
  assert.ok(shown, JSON.stringify(chat.get().error))
  return p
}
export function resourceFlow(setup) {
  test('B1 scoped read-only audit → limited edit → trusted approval and undo; no collateral changes', async t => {
    const f = await setup(t),
      before = await f.layout(),
      untouched = structuredClone(f.icons.filter(i => i.id !== 'steam'))
    const hint = parseResourceEntry({ ...selected, path: 'private', access: 'secret' })
    assert.deepEqual(hint, selected)
    f.chat.entry(hint)
    const { turn, call } = await f.begin('扫描')
    const report = await call('resources.icons.audit', {})
    assert.equal(report.value?.checked, 1, JSON.stringify(report))
    assert.deepEqual(f.fixture.scans, [['steam']])
    assert.deepEqual(f.fixture.writes, [])
    assert.doesNotMatch(JSON.stringify(report), /private|hidden|browser/)
    assert.equal(
      (await call('entry.rename.preview', { targetId: 'browser', value: 'Denied' })).ok,
      false
    )
    assert.equal((await call('resources.categories.query', {})).ok, false)
    const proposed = await call('entry.rename.preview', { targetId: 'steam', value: 'Games' })
    assert.ok(proposed.ok, JSON.stringify(proposed))
    assert.doesNotMatch(JSON.stringify(proposed), /Games|private/)
    await turn.finish(true)
    await approveEntry(f)
    assert.equal(f.icons.find(i => i.id === 'steam').name, 'Games')
    await approveEntry(f, 'undo')
    assert.equal(f.icons.find(i => i.id === 'steam').name, 'steam')
    assert.deepEqual(
      f.icons.filter(i => i.id !== 'steam'),
      untouched
    )
    assert.deepEqual(await f.layout(), before)
    assert.equal(f.ipc.includes('get_icon_edit_source'), false)
    f.chat.choose(selected)
    await assert.rejects(f.begin())
  })
  test('B1 real discover_tools projects only public resource metadata and bounded audit results', async t => {
    const f = await setup(t)
    f.chat.entry(selected)
    const tool = (id, args) => reply([fauxToolCall(id, args)], { stopReason: 'toolUse' })
    await f.prompt('只读扫描重复图标', [
      tool('discover_tools', { query: 'resources.icons.audit' }),
      tool('cap_3', {}),
      reply('ok'),
    ])
    assert.match(JSON.stringify(f.sent), /resources.icons.audit/)
    assert.doesNotMatch(
      JSON.stringify(f.sent),
      /browser|private|managed_versions|launch_arguments|target_path|auditIds|\.exe/
    )
    assert.deepEqual(f.fixture.scans, [['steam']])
  })
  test('B1 import batch reauthorizes the next handle only after the first actual write and receipt', async t => {
    const f = await setup(t)
    await f.chat.openResources('resources')
    await f.chat.localResources()
    const panel = f.chat.get().resources
    t.mock.method(desktopEntries, 'pick', async () => ['C:\\private\\a.lnk', 'C:\\private\\b.lnk'])
    const files = await panel.services.entries.pick(panel.context)
    const promise = runEntryBatch(
      files.map(({ handle, targetId }) => ({
        id: 'entry.import.preview',
        version: 1,
        args: { handle, targetId },
      })),
      panel.run,
      new AbortController().signal
    )
    const baselines = []
    for (let i = 0; i < 2; i++) {
      for (let n = 0; n < 40 && !f.chat.get().plan; n++) await next()
      const p = f.chat.get().plan
      assert.ok(p, JSON.stringify(f.chat.get().error))
      baselines.push(p.context.baseline)
      assert.equal(f.fixture.receipts.size, i)
      assert.doesNotMatch(JSON.stringify(p), /private|\.lnk/)
      await approveEntry(f)
      await next()
    }
    assert.notEqual(...baselines)
    assert.deepEqual(
      (await promise).map(r => r.ok),
      [true, true]
    )
    assert.equal(f.fixture.receipts.size, 2)
  })
  test('B1 L4 remove requires separate scope and trusted dialog; denial never writes', async t => {
    const f = await setup(t)
    f.chat.entry(selected)
    const { turn, call } = await f.begin()
    const result = await call('entry.remove.preview', { targetId: 'steam' })
    assert.ok(result.ok, JSON.stringify(result))
    await turn.finish(true)
    await f.chat.review('submit')
    await f.chat.confirm(f.chat.get().plan, [])
    assert.equal(f.chat.get().error, 'confirmation-required')
    await approveEntry(f, 'submit', false)
    assert.deepEqual(f.fixture.writes, [])
  })
  test('B1 save, compare, version-locked preview, stale revision and undo through W08', async t => {
    const f = await setup(t, 'scroll', {
      items: ['git', 'vscode', 'steam', 'browser', 'pin'].map(key => ({ type: 'icon', key })),
      dockKeys: [],
      slots: null,
      scrollGroups: [
        { id: 'a', name: 'A', icon: 'grid', itemIds: ['git', 'vscode', 'steam', 'browser', 'pin'] },
      ],
      scrollGroupItemsExplicit: true,
    })
    await f.chat.openResources('versions')
    const first = await f.begin()
    const save = await first.call('library.save', { name: 'Work' })
    assert.ok(save.ok, JSON.stringify(save))
    await first.turn.finish(true)
    await f.apply()
    const saved = f.chat.get().plan
    f.chat.choose({ kind: 'all', layoutMode: 'scroll' })
    const changed = await f.begin()
    const rename = await changed.call('group.edit', { groupId: 'a', name: 'Work 2' })
    assert.ok(rename.ok, JSON.stringify(rename))
    await changed.turn.finish(true)
    await f.apply()
    const hint = {
      kind: 'versions',
      source: 'library',
      containerId: 'library:scroll',
      layoutMode: 'scroll',
      selectedIds: ['v0'],
      versionRevision: 0,
    }
    f.chat.choose(hint, { locked: true })
    const second = await f.begin()
    assert.ok((await second.call('library.compare', { versionId: 'v0' })).ok)
    assert.ok((await second.call('library.preview', { versionId: 'v0' })).ok)
    assert.equal((await second.call('library.copy', { versionId: 'v1', name: 'Bad' })).ok, false)
    const restore = await second.call('library.apply', { versionId: 'v0' })
    assert.ok(restore.ok, JSON.stringify(restore))
    await second.turn.finish(true)
    assert.equal((await f.layout()).scrollGroups[0].name, 'Work 2')
    await f.apply()
    assert.equal((await f.layout()).scrollGroups[0].name, 'A')
    await f.chat.review('undo')
    await f.chat.confirm(f.chat.get().plan, [])
    assert.equal((await f.layout()).scrollGroups[0].name, 'Work 2')
    f.chat.choose({ ...hint, versionRevision: 1 })
    await assert.rejects(f.begin())
    await f.chat.reopen(saved)
    await f.chat.review('undo')
    await f.chat.confirm(f.chat.get().plan, [])
    assert.equal(f.fixture.versions.size, 0, JSON.stringify(f.chat.get().error))
  })
  test('B1 explicit category grant only; correction and undo leave layout untouched', async t => {
    const f = await setup(t),
      before = await f.layout()
    f.chat.choose(selected, { categories: true })
    const { turn, call } = await f.begin('只重建应用分类，不动布局')
    const list = await call('resources.categories.query', { ids: ['steam'] })
    assert.equal(list.value?.items[0]?.category, '游戏', JSON.stringify(list))
    assert.equal((await call('resources.categories.query', { ids: ['browser'] })).ok, false)
    const result = await call('resources.categories.plan', {
      op: 'correct',
      ids: ['steam'],
      category: '开发工具',
    })
    assert.ok(result.ok, JSON.stringify(result))
    await turn.finish(true)
    await f.apply()
    assert.deepEqual(await f.layout(), before)
    await f.chat.review('undo')
    await f.chat.confirm(f.chat.get().plan, [])
    assert.equal(f.chat.get().plan.state, 'undone', JSON.stringify(f.chat.get().error))
    assert.deepEqual(await f.layout(), before)
  })
  for (const [key, value] of [
    ['themeMode', 'system'],
    ['launchpadOpenFocusTarget', 'search'],
    ['launchpadBackgroundImage', { resourceId: 'builtin:sunny-clouds' }],
  ])
    test(`B1 actual W08 host: ${key} clear, readback and undo`, async t => {
      const f = await setup(t),
        wall = key === 'launchpadBackgroundImage'
      if (wall)
        for (const target of [f.state, f.saved])
          Object.assign(target, {
            launchpadBackgroundImage: 'data:image/webp;base64,QUJD',
            launchpadBackgroundSource: 'commons:File:private title.jpg',
            autoExtractThemeColor: false,
          })
      const original = f.saved[key]
      f.chat.choose(
        { kind: 'item', source: 'settings', key },
        wall
          ? { related: ['launchpadBackgroundSource', 'autoExtractThemeColor', 'themeAccentColor'] }
          : undefined
      )
      const { turn, call } = await f.begin('调整设置')
      const draft = await call('settings.plan', { changes: [{ op: 'set', key, value }] })
      assert.ok(draft.ok, JSON.stringify(draft))
      await turn.finish(true)
      assert.doesNotMatch(
        JSON.stringify([draft, f.chat.get().plan]),
        /render:|data:image|private title/
      )
      assert.equal(f.saved[key], original)
      await f.apply()
      assert.equal(f.state[key], f.saved[key])
      assert.notEqual(f.saved[key], original)
      await f.chat.review('undo')
      await f.chat.confirm(f.chat.get().plan, [])
      assert.equal(f.chat.get().plan.state, 'undone', JSON.stringify(f.chat.get().error))
      assert.equal(f.saved[key], original)
      assert.equal(f.ipc.includes('load_background_original'), false)
    })
  test('B1 widget query and measured draft, apply and undo', async t => {
    const f = await setup(t)
    f.chat.choose({ kind: 'all', layoutMode: 'scroll' })
    const { turn, call } = await f.begin()
    const q = await call('widget.query', {})
    assert.ok(q.ok, JSON.stringify(q))
    const template = q.value.templates[0]
    assert.ok(template)
    const draft = await call('widget.add', {
      provider: template.provider,
      label: 'Clock',
      spanX: template.minSpanX,
      spanY: template.minSpanY,
      destination: { groupId: 'c', position: 1 },
    })
    assert.ok(draft.ok, JSON.stringify(draft))
    await turn.finish(true)
    await f.apply()
    assert.ok((await f.layout()).items.some(i => i.label === 'Clock'))
    await f.chat.review('undo')
    await f.chat.confirm(f.chat.get().plan, [])
    assert.ok(!(await f.layout()).items.some(i => i.label === 'Clock'))
  })
}
