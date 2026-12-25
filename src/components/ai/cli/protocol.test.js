import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'vite'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { F1 } from '../contracts/tests/fixtures.ts'
import { readLayoutStrict, writePersistedLayout } from '../../icon-grid/services/layoutStore.ts'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'
const [bundle] = await build({
  logLevel: 'error',
  build: {
    write: false,
    lib: { entry: 'src/components/ai/cli/protocol.ts', formats: ['es'] },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
globalThis.window = globalThis
const { handleCli } = await import(
  'data:text/javascript;base64,' +
    Buffer.from(bundle.output.find(o => o.isEntry).code).toString('base64')
)
async function setup(t) {
  const db = new Map(),
    policy = { revision: 1, entries: [] }
  const local = new Map()
  window.localStorage = {
    getItem: k => local.get(k) ?? null,
    setItem: (k, v) => local.set(k, v),
    removeItem: k => local.delete(k),
  }
  window.confirm = async () => true
  setLayoutHistoryPaused(true)
  t.after(() => {
    clearMocks()
    setLayoutHistoryPaused(false)
  })
  mockIPC((name, { key, payload, expectedRevision }) => {
    if (name === 'ai_memory') return structuredClone(policy)
    if (name === 'get_layout_payload') return db.get(key) ?? null
    assert.equal(name, 'set_layout_payload')
    assert.equal(expectedRevision, JSON.parse(db.get(key) ?? '{}').revision ?? 0)
    db.set(key, payload)
  })
  const layout = structuredClone(F1.initial.scroll)
  const measurement = F1.final.preview.measurement
  Object.assign(layout, {
    geometryKey: crypto.randomUUID(),
    columns: measurement.columns,
    pageSize: measurement.rows * measurement.columns,
  })
  await writePersistedLayout(layout, 'scroll', 0, false)
  const icons = layout.items
    .filter(i => i.type === 'icon')
    .map(({ key }) => ({
      id: key,
      name: key,
      item_type: 'executable',
      path: 'C:\\private\\' + key,
    }))
  const values = { ...F1.initial.settings, iconSize: 'medium', launchpadGridViewMode: 'scroll' }
  const host = {
    env: {
      current: () => ({ icons, customNames: {}, launchpadGridViewMode: 'scroll' }),
      refresh() {},
    },
    measure: async ({ layout }) => {
      assert.ok(layout?.columns && layout.pageSize && layout.geometryKey)
      return {
        ...measurement,
        geometryKey: layout.geometryKey,
        columns: layout.columns,
        rows: Math.ceil(layout.pageSize / layout.columns),
      }
    },
    port: {
      read: async keys =>
        Object.fromEntries(keys.map(k => [k, { saved: values[k], effective: values[k] }])),
      async write(changes, guard) {
        guard()
        for (const c of changes) values[c.key] = c.after.saved
      },
    },
  }
  const run = (input, caller = 'cli:1:123') =>
    handleCli(
      { command: 'call', input: JSON.parse(JSON.stringify({ apiVersion: 1, ...input })), caller },
      host
    ).catch(e => {
      throw Error(`${input.action}: ${e.message}`)
    })
  const legacy = (command, input = {}) =>
    handleCli({ command, input, caller: 'cli:1:123' }, host).catch(e => {
      throw Error(e.message)
    })
  return { run, values, policy, layout, legacy, db }
}
for (const id of ['settings.plan', 'group.edit'])
  test(`EXT-01 ${id}: discovery, validation, approval, persisted readback and undo`, async t => {
    const { run, values, layout } = await setup(t)
    const args =
      id === 'settings.plan'
        ? { changes: [{ op: 'set', key: 'iconSize', value: 'small' }] }
        : { groupId: layout.scrollGroups[0].id, name: 'Updated' }
    const call = { id, version: 1, args }
    const catalog = await run({ action: 'list' })
    assert.ok(catalog.items.some(c => c.id === id && c.parameters && !c.unavailableReason))
    await run({ ...call, action: 'validate' })
    const { planId, revision } = await run({ ...call, action: 'preview' })
    const ref = { planId, revision }
    await assert.rejects(run({ ...ref, action: 'submit' }, 'cli:2:123'), /missing/)
    const read = async () =>
      id === 'settings.plan'
        ? values.iconSize
        : (await readLayoutStrict('scroll')).scrollGroups[0].name
    const before = await read()
    assert.equal((await run({ ...ref, action: 'submit' })).state, 'applied')
    assert.equal(await read(), id === 'settings.plan' ? 'small' : 'Updated')
    assert.equal((await run({ ...ref, action: 'submit' })).state, 'applied')
    assert.equal((await run({ ...ref, action: 'undo' })).state, 'undone')
    assert.equal(await read(), before)
  })
test('EXT-01 public operations and cancellation never ask for write consent', async t => {
  const { run, values, legacy, db } = await setup(t)
  let prompts = 0
  window.confirm = () => {
    prompts++
    return false
  }
  const catalog = await legacy('capabilities')
  assert.equal(catalog.items.find(c => c.id === 'skills.preview').unavailableReason, 'local-only')
  assert.ok(catalog.items.find(c => c.id === 'skills.preview').gap)
  assert.ok((await run({ action: 'list', query: 'settings' })).items.length)
  await run({ action: 'query', id: 'settings.query', version: 1, args: { query: 'iconSize' } })
  const call = {
    id: 'settings.plan',
    version: 1,
    args: { changes: [{ op: 'set', key: 'iconSize', value: 'small' }] },
  }
  const before = [...db]
  await assert.rejects(
    run({
      ...call,
      action: 'validate',
      args: { changes: [{ op: 'set', key: 'iconSize', value: 'invalid-value' }] },
    }),
    /invalid/
  )
  await run({ ...call, action: 'validate' })
  assert.deepEqual([...db], before)
  const preview = async () => {
    const { planId, revision } = await run({ ...call, action: 'preview' })
    return { planId, revision }
  }
  const ref = await preview()
  assert.equal((await run({ ...ref, action: 'result' })).state, 'preview')
  await run({ ...ref, action: 'cancel' })
  const next = await preview()
  const { version, icons } = await legacy('list')
  await legacy('get')
  const groups = [{ folder_name: 'Utilities', icon_keys: icons.slice(0, 2).map(i => i.key) }]
  const original = await readLayoutStrict('scroll')
  await legacy('validate', { version, groups })
  const { planId } = await legacy('preview', { version, groups })
  assert.equal((await legacy('result', { planId })).state, 'preview')
  assert.equal(prompts, 0)
  await assert.rejects(legacy('apply', { planId }))
  await assert.rejects(run({ ...next, action: 'submit' }), /cancelled/)
  assert.equal(prompts, 2)
  assert.deepEqual(await readLayoutStrict('scroll'), original)
  assert.equal(values.iconSize, 'medium')
  await legacy('revoke', { planId })
  await run({ action: 'revoke' })
  window.confirm = () => {
    prompts++
    return true
  }
  await assert.rejects(run({ ...next, action: 'submit' }), /missing/)
  assert.equal(prompts, 2)
  assert.equal(values.iconSize, 'medium')
})
test('EXT-01 rejecting undo or revoking during approval leaves the effective setting alone', async t => {
  const { run, values } = await setup(t)
  const { planId, revision } = await run({
    action: 'preview',
    id: 'settings.plan',
    version: 1,
    args: { changes: [{ op: 'set', key: 'iconSize', value: 'small' }] },
  })
  await run({ action: 'submit', planId, revision })
  window.confirm = () => false
  await assert.rejects(run({ action: 'undo', planId, revision }), /cancelled/)
  window.confirm = async () => {
    await run({ action: 'revoke' })
    return true
  }
  await assert.rejects(run({ action: 'undo', planId, revision }), /denied/)
  assert.equal(values.iconSize, 'small')
})
test('EXT-01 rejects injected grants, unsupported versions, cancelled and revoked tasks', async t => {
  const { run, values } = await setup(t)
  const call = {
    action: 'preview',
    id: 'settings.plan',
    version: 1,
    args: { changes: [{ op: 'set', key: 'iconSize', value: 'small' }] },
  }
  await assert.rejects(run({ ...call, apiVersion: 2 }), /unsupported-version/)
  await assert.rejects(run({ ...call, approved: true }), /invalid/)
  const { planId, revision } = await run(call)
  await run({ action: 'cancel', planId, revision })
  await assert.rejects(run({ action: 'submit', planId, revision }), /conflict/)
  await run({ action: 'revoke' })
  await assert.rejects(run({ action: 'result', planId, revision }), /missing/)
  assert.equal(values.iconSize, 'medium')
})
