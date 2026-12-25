import assert from 'node:assert/strict'
import test from 'node:test'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { setActiveLanguage } from '../../../lib/i18n/language.ts'
import { readLayoutStrict, writePersistedLayout } from '../../icon-grid/services/layoutStore.ts'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'
import { F1 } from '../contracts/tests/fixtures.ts'
import { adoptLayout, executeLayout } from './legacy.ts'
import { layoutSummary } from './summary.ts'
import { organize } from '../organizeService.ts'

const snapshot = {
  scope: 'paged',
  version: 'b5',
  icons: F1.initial.paged.items.map((item, i) => ({
    key: item.key,
    name: ['Editor', 'Git', 'Game', 'Browser', 'Pinned'][i],
  })),
}

test('reorder only: no empty commit, exact positions in the reversed chat undo and cancellation leaves layout untouched', async t => {
  let accepted = false
  const prompts = []
  globalThis.window = {
    crypto: globalThis.crypto,
    confirm: p => {
      prompts.push(p)
      return accepted
    },
  }
  setLayoutHistoryPaused(true)
  t.after(() => {
    clearMocks()
    delete globalThis.window
    setLayoutHistoryPaused(false)
  })
  const db = new Map()
  let writes = 0
  mockIPC((command, { key, payload }) => {
    if (command === 'get_layout_payload') return db.get(key) ?? null
    writes++
    db.set(key, payload)
  })
  await writePersistedLayout({ ...F1.initial.paged, columns: 4, pageSize: 4 }, 'paged', 0, false)
  const original = await readLayoutStrict('paged')
  assert.equal(
    await adoptLayout(
      snapshot,
      original,
      { ...original, checksum: '00000000', revision: 19 },
      'cli'
    ),
    null
  )
  const current = {
    launchpadGridViewMode: 'paged',
    icons: snapshot.icons.map(i => ({
      id: i.key,
      name: i.name,
      item_type: 'app',
      path: '',
      target_path: '',
    })),
    customNames: {},
  }
  const env = { current: () => current, refresh: () => assert.fail('unexpected refresh') }
  const { version } = await organize({ action: 'list', input: {} }, env)
  const unchanged = await organize(
    { action: 'commit', input: { previewId: 'p', version } },
    { ...env, currentPreview: () => ({ layout: original, scope: 'paged', version, websites: [] }) }
  )
  assert.equal(unchanged.unchanged, true)
  assert.equal(unchanged.planRef, undefined)
  assert.equal(writes, 1)
  const draft = {
    ...original,
    placements: undefined,
    coordinates: undefined,
    slots: ['git', 'vscode', 'steam', 'browser'],
  }
  const ref = await adoptLayout(snapshot, original, draft, 'chat')
  await executeLayout(
    ref,
    'chat',
    false,
    async () => snapshot,
    () => draft
  )
  const before = await readLayoutStrict('paged')
  await assert.rejects(
    executeLayout(ref, 'chat', true, async () => snapshot),
    /取消/
  )
  assert.deepEqual(await readLayoutStrict('paged'), before)
  assert.match(prompts[0].split('变更后')[0], /Editor.*位置 2/)
  assert.match(prompts[0].split('变更后')[1], /Editor.*位置 1/)
  assert.doesNotMatch(prompts[0], /vscode|\[\]/)
  accepted = true
  await executeLayout(ref, 'chat', true, async () => snapshot)
  assert.equal(prompts[0], prompts[1])
  assert.deepEqual((await readLayoutStrict('paged')).slots, original.slots)
})

test('bounded localized sidebar, membership and Dock changes use labels, not raw IDs or private paths', () => {
  const old = F1.initial.scroll
  const draft = {
    ...F1.final.preview.draft,
    dockKeys: ['git'],
    scrollGroups: F1.final.preview.draft.scrollGroups.map(g => ({
      ...g,
      itemIds: g.itemIds.map(key => (key === 'git' ? 'pin' : key)),
    })),
  }
  const first = layoutSummary({ ...snapshot, scope: 'scroll' }, old, draft)
  assert.match(first.before, /侧栏/)
  assert.match(first.before, /Dock 1: .*Pinned/)
  assert.match(first.after, /Dock 1: .*Git/)
  assert.match(first.after, /分组.*开发工具/)
  assert.doesNotMatch(first.after, /vscode|home|\[\]/)
  const icons = Array.from({ length: 500 }, (_, i) => ({
    key: `private-key-${i}`,
    name:
      i === 0
        ? 'C:\\Private\\file.lnk'
        : i === 1
          ? 'https://example.org/?token=private'
          : i === 2
            ? '\n\u202Edata'
            : 'x'.repeat(200),
  }))
  const layout = {
    items: icons.map(i => ({ type: 'icon', key: i.key })),
    slots: icons.map(i => i.key),
    dockKeys: [],
  }
  setActiveLanguage('en')
  try {
    const summary = layoutSummary({ ...snapshot, icons }, layout, {
      ...layout,
      slots: [...layout.slots].reverse(),
    })
    assert.match(summary.before, /Paged.*500 changes/)
    assert.match(summary.after, /490 not shown/)
    assert.doesNotMatch(JSON.stringify(summary), /Private|example|private-key|\u202E/)
    assert.ok(summary.before.length < 1000 && summary.after.length < 1000)
  } finally {
    setActiveLanguage('zh')
  }
})
