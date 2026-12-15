import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildAiOrganizeLayoutWrite,
  prepareOrganizedLayout,
  resolveAiOrganizeLayoutScope,
} from './aiOrganizeLayout.ts'
import { prepareMeasuredPagedLayout } from '../icon-grid/domain/pagedLayoutHydration.ts'

const defaultName = index => `Group ${index + 1}`
const icon = key => ({ kind: 'icon', key })
const folder = id => ({ kind: 'folder', id, name: id, size: '1x1', children: [] })
const layout = ({ slots = [], scrollGroups, explicit = false, pageSize } = {}) => ({
  items: [],
  slots,
  dockKeys: [],
  scrollGroups,
  scrollGroupItemsExplicit: explicit,
  pageSize,
})

test('maps paged mode to paged scope without creating scroll groups', () => {
  assert.equal(resolveAiOrganizeLayoutScope('paged'), 'paged')
  assert.deepEqual(
    buildAiOrganizeLayoutWrite({
      viewMode: 'paged',
      items: [icon('a')],
      baselineLayout: layout({
        scrollGroups: [{ id: 'old', name: 'Old', icon: 'code', itemIds: ['a'] }],
      }),
      defaultScrollGroupName: defaultName,
    }),
    { scope: 'paged' }
  )
})

test('organized folders survive measured layout hydration without another reflow', () => {
  const items = [{ ...folder('new'), size: '2x2' }, icon('dock'), icon('b')]
  const baselineLayout = { ...layout({ pageSize: 12 }), columns: 4, dockKeys: ['dock', 'gone'] }
  const prepared = prepareOrganizedLayout({
    items,
    viewMode: 'paged',
    baselineLayout,
    defaultScrollGroupName: defaultName,
  })
  assert.deepEqual(prepared.dock, ['dock'])
  assert.equal(prepared.slots[0], 'folder:new')
  assert.ok(!prepared.slots.includes('dock'))
  const hydrated = prepareMeasuredPagedLayout({
    layout: baselineLayout,
    items,
    dockKeys: prepared.dock,
    slots: prepared.slots,
    geometry: { key: 'grid', columns: 4, rows: 3 },
  })
  assert.deepEqual(hydrated.slots, prepared.slots)
})

test('prepends newly created AI folders to the first scroll group', () => {
  const result = buildAiOrganizeLayoutWrite({
    viewMode: 'scroll',
    items: [icon('a'), icon('b'), folder('folder-1'), icon('c')],
    baselineLayout: layout({
      explicit: true,
      scrollGroups: [
        { id: 'work', name: ' Work ', icon: 'briefcase', itemIds: ['b', 'missing', 'a', 'b'] },
        { id: 'play', name: 'Play', icon: 'gamepad', itemIds: ['c', 'a'] },
      ],
    }),
    defaultScrollGroupName: defaultName,
  })

  assert.equal(result.scope, 'scroll')
  // 新建文件夹从恢复位置（最后一个网格）挪到第一个网格开头，整理结果可见性优先。
  assert.deepEqual(result.scrollGroups, [
    { id: 'work', name: 'Work', icon: 'briefcase', itemIds: ['folder:folder-1', 'b', 'a'] },
    { id: 'play', name: 'Play', icon: 'gamepad', itemIds: ['c'] },
  ])

  const representedIds = result.scrollGroups.flatMap(group => group.itemIds)
  assert.deepEqual([...representedIds].sort(), ['a', 'b', 'c', 'folder:folder-1'])
  assert.equal(new Set(representedIds).size, 4)
})

test('keeps pre-existing folders in place while prepending new AI folders', () => {
  const baselineLayout = layout({
    explicit: true,
    scrollGroups: [
      { id: 'work', name: 'Work', icon: 'briefcase', itemIds: ['folder:old', 'a'] },
      { id: 'play', name: 'Play', icon: 'gamepad', itemIds: [] },
    ],
  })
  baselineLayout.items = [{ type: 'folder', id: 'old', name: 'old', children: [] }]

  const result = buildAiOrganizeLayoutWrite({
    viewMode: 'scroll',
    items: [icon('a'), folder('old'), folder('new-1'), icon('b')],
    baselineLayout,
    defaultScrollGroupName: defaultName,
  })

  // 用户已有的 old 文件夹保持在原分组；本次 AI 新建的 new-1 前置到第一组开头。
  assert.deepEqual(result.scrollGroups, [
    { id: 'work', name: 'Work', icon: 'briefcase', itemIds: ['folder:new-1', 'folder:old', 'a'] },
    { id: 'play', name: 'Play', icon: 'gamepad', itemIds: ['b'] },
  ])
})

test('migrates legacy slots after removing desktop and customapp prefixes', () => {
  const result = buildAiOrganizeLayoutWrite({
    viewMode: 'scroll',
    items: [icon('a'), icon('b'), icon('c'), folder('folder-1')],
    baselineLayout: layout({
      slots: ['desktop:a', 'customapp:b', null, 'c'],
      pageSize: 2,
      scrollGroups: [
        { id: 'first', name: 'First', icon: 'grid', itemIds: [] },
        { id: 'second', name: 'Second', icon: 'code', itemIds: [] },
      ],
    }),
    defaultScrollGroupName: defaultName,
  })

  // folder-1 不在基线里，视为 AI 新建文件夹，前置到第一个网格。
  assert.deepEqual(result.scrollGroups, [
    { id: 'first', name: 'First', icon: 'grid', itemIds: ['folder:folder-1', 'a', 'b'] },
    { id: 'second', name: 'Second', icon: 'code', itemIds: ['c'] },
  ])
})

test('creates one default group for an empty scroll baseline', () => {
  const result = buildAiOrganizeLayoutWrite({
    viewMode: 'scroll',
    items: [folder('folder-1'), icon('a')],
    baselineLayout: null,
    defaultScrollGroupName: defaultName,
  })

  assert.deepEqual(result.scrollGroups, [
    {
      id: 'scroll-group-migrated-1',
      name: 'Group 1',
      icon: 'grid',
      itemIds: ['folder:folder-1', 'a'],
    },
  ])
})
