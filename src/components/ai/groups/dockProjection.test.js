import test from 'node:test'
import assert from 'node:assert/strict'
import { F1 } from '../contracts/tests/fixtures.ts'
import {
  createCanonicalLayoutSnapshot,
  materializeLayoutFromCanonicalPlacements,
} from '../../icon-grid/domain/canonicalLayout.ts'
import {
  initializeGroupLayout,
  planGroupChange,
  projectGroupLayout,
  unprojectGroupEdit,
} from './index.ts'

function fixture(mode, rich = false) {
  const { preview, plan } = structuredClone(F1.first)
  const layouts = structuredClone(F1.initial)
  const layout = layouts[mode]
  if (rich) {
    layout.items.push(
      { type: 'folder', id: 'fixed', name: 'Pinned', children: ['one', 'two'], size: '2x1' },
      { type: 'icon', key: 'last' }
    )
    layout.dockKeys = ['folder:fixed', null, 'pin', 'last']
    layout.hotseatEntries = [
      { kind: 'item', id: 'folder:fixed' },
      null,
      { kind: 'placeholder', placeholder: 'divider' },
      { kind: 'item', id: 'pin' },
      { kind: 'item', id: 'last' },
    ]
    Object.assign(preview.measurement, { columns: 2, rows: 1 })
  }
  preview.mode = mode
  preview.settings.target = { dockEnabled: false }
  preview.settings.diffs = [
    {
      id: 'dock',
      kind: 'setting',
      key: 'dockEnabled',
      saved: true,
      effective: true,
      target: false,
    },
  ]
  const context = plan.context
  context.layoutMode = mode
  context.scope.allowedIds.push('pin', 'folder:fixed', 'one', 'two', 'last', 'folder:new')
  context.scope.protectedIds = []
  context.scope.operations = ['group.create', 'group.move', 'layout.arrange', 'folder.create']
  const icons = layout.items
    .flatMap(i => (i.type === 'icon' ? [i.key] : i.children))
    .map(id => ({ id, item_type: 'shortcut' }))
  const before = structuredClone(layouts)
  const init = initializeGroupLayout(preview, layouts, icons, i => `Grid ${i + 1}`, false)
  assert.ok(init.ok, JSON.stringify(init))
  const state = {
    ...init.value,
    currentGroupId: mode === 'scroll' ? 'home' : null,
    reservedGroupIds: ['dev'],
    reservedFolderId: 'folder:new',
  }
  return { state, context, layouts, before, icons }
}

for (const mode of ['paged', 'scroll']) {
  test(`SET-02: ${mode} hiding only projects F1 pin once; reopening restores the original Dock`, () => {
    const { state, layouts, before } = fixture(mode)
    const { preview, renderLayout } = state
    assert.deepEqual(preview.draft.dockKeys, ['pin'])
    assert.deepEqual(renderLayout.dockKeys, [])
    assert.equal(renderLayout.slots.filter(id => id === 'pin').length, 1)
    if (mode === 'scroll')
      assert.equal(
        renderLayout.scrollGroups.flatMap(g => g.itemIds).filter(id => id === 'pin').length,
        1
      )
    assert.deepEqual(projectGroupLayout(preview).value, renderLayout)
    renderLayout.slots[0] = 'mutated view'
    assert.notEqual(preview.draft.slots[0], 'mutated view')
    const restored = projectGroupLayout({
      ...preview,
      settings: { ...preview.settings, target: { dockEnabled: true } },
    })
    assert.deepEqual(restored.value, preview.draft)
    assert.deepEqual(preview.original, before[mode])
    assert.deepEqual(layouts, before)
  })
  test(`SET-02: ${mode} edit while hidden preserves pinned folder, sparse order, placeholders and other mode`, () => {
    const { state, context, layouts, before, icons } = fixture(mode, true)
    const { renderLayout } = state
    assert.deepEqual(renderLayout.slots.filter(Boolean).slice(-3), ['folder:fixed', 'pin', 'last'])
    assert.equal(renderLayout.slots.includes('one'), false)
    assert.equal(renderLayout.hotseatEntries, undefined)
    assert.deepEqual(
      materializeLayoutFromCanonicalPlacements(renderLayout).slots,
      renderLayout.slots
    )
    const command =
      mode === 'scroll'
        ? { id: 'group.create', args: { name: 'Dev', itemIds: ['git'] } }
        : { id: 'layout.arrange', args: { priority: ['git'] } }
    const changed = planGroupChange(state, context, command)
    assert.ok(changed.ok, JSON.stringify(changed))
    const { preview, targetIds } = changed.value
    assert.ok(!targetIds.includes('pin'))
    const durable = preview.draft
    assert.deepEqual(durable.dockKeys, before[mode].dockKeys)
    assert.deepEqual(durable.hotseatEntries, before[mode].hotseatEntries)
    assert.deepEqual(durable.items.find(i => i.type === 'folder').children, ['one', 'two'])
    assert.ok(!durable.slots.includes('pin'))
    const projected = projectGroupLayout(preview).value
    if (mode === 'scroll') {
      assert.deepEqual(durable.scrollGroups.at(-1).itemIds, ['git'])
      assert.deepEqual(projected.scrollGroups.at(-1).itemIds, [
        'git',
        'folder:fixed',
        'pin',
        'last',
      ])
    } else assert.equal(projected.slots[0], 'git')
    const snapshot = createCanonicalLayoutSnapshot(durable)
    const reopen = initializeGroupLayout(
      {
        ...preview,
        layoutRevision: 0,
        settings: { ...preview.settings, target: { dockEnabled: true }, diffs: [] },
      },
      { ...layouts, [mode]: snapshot },
      icons,
      () => 'Default',
      true
    )
    assert.ok(reopen.ok, JSON.stringify(reopen))
    assert.deepEqual(reopen.value.renderLayout.dockKeys, before[mode].dockKeys)
    assert.deepEqual(reopen.value.renderLayout.hotseatEntries, before[mode].hotseatEntries)
    assert.ok(!reopen.value.renderLayout.slots.includes('pin'))
    assert.deepEqual(layouts, before)
    assert.deepEqual(preview.original, before[mode])
    const attack =
      mode === 'scroll'
        ? { id: 'group.move', args: { targetId: 'home', itemIds: ['folder:fixed'] } }
        : { id: 'folder.create', args: { name: 'oops', itemIds: ['one', 'git'] } }
    assert.equal(
      planGroupChange({ ...state, protectedIds: [] }, context, attack).reason,
      'protected'
    )
    assert.equal(
      planGroupChange({ ...state, preview: { ...preview, draft: projected } }, context, command)
        .reason,
      'conflict'
    )
  })
  test(`SET-02: ${mode} manual edits strip projected pins and reject pin changes or stale geometry`, () => {
    const { state } = fixture(mode, true)
    const { preview, renderLayout } = state
    const edit = {
      planId: preview.planId,
      revision: preview.revision,
      layoutRevision: preview.layoutRevision,
      geometryKey: preview.measurement.geometryKey,
      placements: renderLayout.placements,
      groups: structuredClone(renderLayout.scrollGroups),
    }
    if (edit.groups) edit.groups[0].itemIds.splice(0, 2, 'git', 'vscode')
    const clean = unprojectGroupEdit(preview, edit)
    assert.ok(clean.ok)
    assert.deepEqual(clean.value.placements, [])
    if (edit.groups)
      assert.deepEqual(clean.value.groups[0].itemIds, ['git', 'vscode', 'steam', 'browser'])
    if (mode === 'paged') {
      const swapped = edit.placements.map(p =>
        p.id === 'vscode'
          ? { ...p, col: 1, rank: 1 }
          : p.id === 'git'
            ? { ...p, col: 0, rank: 0 }
            : p
      )
      const delta = unprojectGroupEdit(preview, { ...edit, placements: swapped })
      assert.deepEqual(
        delta.value.placements.map(p => p.id),
        ['vscode', 'git']
      )
    }
    const moved = { ...edit.placements.find(p => p.id === 'pin'), page: 0 }
    assert.equal(unprojectGroupEdit(preview, { ...edit, placements: [moved] }).reason, 'protected')
    assert.equal(unprojectGroupEdit(preview, { ...edit, revision: 0 }).reason, 'conflict')
    if (edit.groups) {
      edit.groups[0].itemIds.pop()
      assert.equal(unprojectGroupEdit(preview, edit).reason, 'protected')
    }
  })
}
