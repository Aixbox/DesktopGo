import test from 'node:test'
import assert from 'node:assert/strict'
import { projectInventory, projectionRequest, projectedInventory } from './inventory.ts'
import { captureEntry } from '../preview/entry.ts'
import { resolveScope } from './scope.ts'
import { HIDDEN_ENTRY } from '../../../lib/hiddenIcons.ts'
import { F1 } from '../contracts/tests/fixtures.ts'
import { webForbidden } from './history.ts'

const items = ['git', 'vscode', 'browser', 'steam', 'pin'].map(id => ({
  id,
  name: 'Name ' + id,
  item_type: 'shortcut',
  path: 'PRIVATE',
  target_path: 'D:\\Private\\target.exe',
  working_directory: 'PRIVATE',
  launch_arguments: '',
}))
test('Projection discloses selected metadata only; same-name target changes are detected without disclosing paths', async () => {
  const choice = captureEntry('paged', 'page-0', ['git'])
  const request = projectionRequest(choice, F1.initial.paged, true)
  const data = await projectInventory({ icons: items }, request)
  assert.deepEqual(
    data.items.filter(i => i.name).map(i => i.id),
    ['git']
  )
  assert.equal(data.items.find(i => i.id === HIDDEN_ENTRY).special, true)
  assert.doesNotMatch(JSON.stringify(data), /private|target_path|launch_arguments|Name steam/i)
  const next = structuredClone(items)
  next[0].target_path = 'other.exe'
  assert.notEqual((await projectInventory({ icons: next }, request)).identity, data.identity)
  const missing = await projectInventory({ icons: items.slice(1) }, request)
  assert.throws(() => projectedInventory(missing, F1.initial.paged, 'paged'), /conflict/)
  await assert.rejects(projectInventory({ icons: items, loading: true }, request), /unavailable/)
})
test('F2: explicitly selecting a pinned folder still cannot move it or expose its members', () => {
  const choice = captureEntry('scroll', 'home', [], { kind: 'folder', id: 'folder:fixed' })
  const inventory = {
    icons: items,
    mode: 'scroll',
    layout: {
      items: [{ id: 'fixed', type: 'folder', children: ['git', 'vscode'], name: 'fixed' }],
      scrollGroups: [
        { id: 'home', name: '同名', itemIds: [] },
        { id: 'other', name: '同名', itemIds: [] },
      ],
      dockKeys: ['folder:fixed'],
    },
  }
  assert.throws(
    () =>
      resolveScope(
        { choice, destinationId: 'other' },
        inventory,
        { entries: [] },
        'scroll',
        's',
        't',
        'base'
      ),
    /missing|protected/
  )
})
test('Read-only, layout-only, settings-only and offline instructions disable additional searches', () => {
  for (const text of [
    '只读',
    '只排版',
    '只改设置',
    '不要联网',
    'offline',
    'settings only',
    'read only',
  ])
    assert.equal(webForbidden(text), true)
})
