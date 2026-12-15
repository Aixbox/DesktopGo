import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { setLayoutHistoryPaused } from '../layout-library/layoutLibrary.ts'
import { hydrateLayout, readLayoutStrict, writeLayout } from '../icon-grid/services/layoutStore.ts'
import { organize } from './organizeService.ts'

const icons = ['one', 'two', 'three', 'four'].map(id => ({
  id,
  name: id,
  path: `C:\\Private\\${id}.lnk`,
  target_path: `C:\\Private\\${id}.exe`,
  item_type: 'app',
}))

for (const scope of ['paged', 'scroll']) {
  test(`${scope} CLI and chat share version checks and the real layout writer`, async context => {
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
    let refreshes = 0
    const current = { launchpadGridViewMode: scope, icons, customNames: {} }
    const environment = {
      current: () => current,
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
    assert.deepEqual(await readLayoutStrict(scope), baseline)
    assert.equal(refreshes, 0)
    await run('apply', { planId })
    const applied = await readLayoutStrict(scope)
    assert.equal(applied.items[0].name, '工具')
    assert.deepEqual(applied.items[0].children, ['two', 'one'])
    assert.deepEqual(applied.dockKeys, ['four'])
    assert.equal(refreshes, 1)
    await assert.rejects(run('commit', plan), /变更/)
    await run('restore', { planId })
    const restored = await readLayoutStrict(scope)
    assert.deepEqual(restored.items, baseline.items)
    assert.deepEqual(restored.slots, baseline.slots)
    assert.equal(refreshes, 2)
    await assert.rejects(run('restore', { planId }), /expired/)
    const snapshot = await run('snapshot')
    await run('commit', { version: snapshot.version, groups })
    assert.equal((await run('get')).folders[0].name, '工具')
    assert.equal(refreshes, 3)
  })
}
