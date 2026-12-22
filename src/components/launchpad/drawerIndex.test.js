import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDrawerIndex, getAdjacentPopulatedDrawerGroup } from './drawerIndex.ts'

const icon = (id, name) => ({ id, path: id, name })

test('drawer index wheel navigation skips empty groups in both directions and stops at bounds', () => {
  const groups = buildDrawerIndex(
    [icon('a', 'Alpha'), icon('c', 'Charlie'), icon('hash', '9 Lives')],
    {},
    'en'
  )

  assert.equal(getAdjacentPopulatedDrawerGroup(groups, 'A', 1), 'C')
  assert.equal(getAdjacentPopulatedDrawerGroup(groups, 'C', 1), '#')
  assert.equal(getAdjacentPopulatedDrawerGroup(groups, '#', 1), undefined)
  assert.equal(getAdjacentPopulatedDrawerGroup(groups, '#', -1), 'C')
  assert.equal(getAdjacentPopulatedDrawerGroup(groups, 'C', -1), 'A')
  assert.equal(getAdjacentPopulatedDrawerGroup(groups, 'A', -1), undefined)
  assert.equal(getAdjacentPopulatedDrawerGroup(groups, undefined, 1), 'A')
  assert.equal(getAdjacentPopulatedDrawerGroup(groups, undefined, -1), '#')
})

test('drawer keeps all index targets, even with no visible entries', () => {
  const groups = buildDrawerIndex(
    [
      { ...icon('private', 'Hidden'), hidden: true },
      { ...icon('entry', 'Vault'), hiddenEntry: true },
    ],
    {},
    'en'
  )
  assert.equal(groups.map(group => group.letter).join(''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#')
  assert.ok(groups.every(group => group.items.length === 0))
})

test('drawer groups visible names, sorting numbers naturally and ties in library order', () => {
  const icons = [
    icon('a', 'App 10'),
    icon('b', ' Zed '),
    icon('c', 'app 2'),
    icon('d', 'App 2'),
    icon('e', 'Aardvark'),
  ]
  const groups = buildDrawerIndex(icons, { b: ' APP 2 ', e: '  ' }, 'en')
  assert.deepEqual(
    groups[0].items.map(item => item.icon.id),
    ['e', 'b', 'c', 'd', 'a']
  )
  assert.equal(groups[0].items[1].name, 'APP 2')
  assert.equal(groups[25].items.length, 0)
  assert.deepEqual(
    icons.map(item => item.id),
    ['a', 'b', 'c', 'd', 'e']
  )

  const refreshed = buildDrawerIndex(icons.slice(1), { c: 'zoom' }, 'en')
  assert.deepEqual(
    refreshed[25].items.map(item => item.name),
    ['Zed', 'zoom']
  )
  assert.deepEqual(
    refreshed[0].items.map(item => item.name),
    ['Aardvark', 'App 2']
  )
})

test('drawer groups Chinese names by pinyin initial and keeps other scripts under #', () => {
  const names = ['文件夹', '阿里', '微信', '中文', '2026', '+', ' ', '9', 'ß', '💡']
  const groups = buildDrawerIndex(
    names.map((name, i) => icon(String(i), name)),
    {},
    'zh'
  )
  const byLetter = new Map(groups.map(group => [group.letter, group.items]))
  assert.equal(byLetter.get('W').find(item => item.name === '文件夹')?.name, '文件夹')
  assert.equal(byLetter.get('A').find(item => item.name === '阿里')?.name, '阿里')
  assert.equal(byLetter.get('W').find(item => item.name === '微信')?.name, '微信')
  assert.equal(byLetter.get('Z').find(item => item.name === '中文')?.name, '中文')

  const other = groups.at(-1)
  assert.equal(other.letter, '#')
  assert.deepEqual(
    other.items.map(item => item.name),
    names
      .slice(4)
      .map(name => name.trim())
      .sort((a, b) => a.localeCompare(b, 'zh', { numeric: true, sensitivity: 'base' }))
  )
})
