import assert from 'node:assert/strict'
import test from 'node:test'
import { SCROLL_LAYOUT_KEY } from '../../icon-grid/services/layoutStore.ts'
import { changedLayoutImpacts } from '../preferences/layoutImpacts.ts'
import { rememberGuard } from './impacts.ts'
import * as hidden from '../../../lib/hiddenIcons.ts'
import { createPrivateTask } from '../../settings/personalVisibilityTask.ts'

const selected = {
  kind: 'resources',
  source: 'library',
  containerId: null,
  layoutMode: 'scroll',
  selectedIds: ['steam'],
  libraryVersion: 'a'.repeat(64),
}
const protect = (f, topic, revision = 3) => {
  f.fixture.policy = {
    revision,
    entries: [{ topic, origin: 'user', choice: 'protect', paused: false }],
  }
}
const correction = { op: 'correct', ids: ['steam'], category: '开发工具' }
async function clock(f) {
  f.chat.choose({ kind: 'all', layoutMode: 'scroll' })
  const { turn, call } = await f.begin('添加组件')
  const q = await call('widget.query', {})
  const template = q.value.templates[0]
  const result = await call('widget.add', {
    provider: template.provider,
    label: 'Clock',
    spanX: template.minSpanX,
    spanY: template.minSpanY,
    destination: { groupId: 'c', position: 1 },
  })
  await turn.finish(true)
  return result
}
async function category(f, suggest = false) {
  f.chat.choose(selected, { categories: true, suggest })
  const { turn, call } = await f.begin('只重建应用分类，不动布局')
  const result = await call('resources.categories.plan', correction)
  await turn.finish(true)
  return result
}
async function confirm(f, direction = 'submit') {
  await f.chat.review(direction)
  await new Promise(setImmediate)
  const p = f.chat.get().plan
  await f.chat.confirm(p, p.confirmations)
}
export function protectionFlow(setup) {
  for (const change of ['object', 'policy', 'access', 'revoked'])
    test(`B1 Settings L4 private restore rejects changed ${change}`, async t => {
      const f = await setup(t)
      const row = {
        id: 'local',
        name: 'Local',
        path: 'local',
        target_path: 'initial',
        hidden: true,
        item_type: 'shortcut',
      }
      let access = 'token'
      t.mock.method(hidden.hiddenIcons, 'snapshot', () => ({ access }))
      t.mock.method(hidden.hiddenIcons, 'list', async token =>
        token ? [structuredClone(row)] : []
      )
      const abort = new AbortController()
      const task = createPrivateTask({
        id: 'private',
        ids: [],
        revision: 3,
        version: selected.libraryVersion,
        signal: abort.signal,
      })
      const p = await task.draft(row.id, false, row.name)
      if (change === 'object') row.target_path = 'different'
      if (change === 'policy') protect(f, 'icons', 4)
      if (change === 'access') access = undefined
      if (change === 'revoked') abort.abort()
      const outcome = await task.confirm(p).catch(() => null)
      assert.notEqual(outcome?.state, 'applied')
      assert.equal(f.ipc.includes('unhide_icons'), false)
      assert.doesNotMatch(JSON.stringify(f.chat.get().history), /local|token/)
      task.dispose()
    })
  for (const [topic, action, allowed] of [
    ['widgets', clock, false],
    ['categories', category, false],
    ['folders', clock, true],
    ['layout', category, true],
  ])
    test(`B1 policy ${topic} / ${action.name}`, async t => {
      const f = await setup(t)
      protect(f, topic)
      const result = await action(f)
      assert.equal(result.ok, allowed, JSON.stringify(result))
      if (allowed) await f.apply()
      else assert.equal(f.chat.get().plan, null)
      assert.equal(
        (await f.layout()).items.some(i => i.label === 'Clock'),
        action === clock && allowed
      )
    })
  test('B1 suggestion mode cannot create a category draft', async t => {
    const f = await setup(t)
    assert.equal((await category(f, true)).ok, false)
    assert.equal(f.chat.get().plan, null)
  })
  test('B1 revoked protection during the enqueued layout baseline read fences actual IPC', async t => {
    const f = await setup(t)
    assert.ok((await clock(f)).ok)
    let applying = false,
      reads = 0,
      writes = 0
    f.fixture.observe = (cmd, a) => {
      if (cmd === 'set_layout_payload' && a.payload.includes('"state":"applying"')) applying = true
      if (cmd === 'get_layout_payload' && a.key === SCROLL_LAYOUT_KEY && applying && ++reads === 2)
        protect(f, 'widgets', 4)
      if (cmd === 'set_layout_payload' && a.key === SCROLL_LAYOUT_KEY) writes++
    }
    await confirm(f)
    assert.ok(reads >= 2)
    assert.equal(writes, 0)
    assert.notEqual(f.chat.get().plan.state, 'applied')
    assert.equal(
      (await f.layout()).items.some(i => i.label === 'Clock'),
      false
    )
  })
  test('B1 late personal entry approval after policy change writes nothing', async t => {
    const f = await setup(t)
    f.chat.entry(selected)
    const { turn, call } = await f.begin('改名')
    assert.ok((await call('entry.rename.preview', { targetId: 'steam', value: 'Games' })).ok)
    await turn.finish(true)
    const dialog = f.chat.get().services.confirmation
    const stop = dialog.subscribe(() => {
      const review = dialog.read()
      if (review) {
        protect(f, 'icons', 4)
        dialog.decide(review, true, { isTrusted: true })
      }
    })
    await confirm(f)
    stop()
    assert.ok(f.fixture.policy)
    assert.deepEqual(f.fixture.writes, [])
    assert.equal(f.chat.get().plan.state, 'failed')
    assert.equal(f.chat.get().plan.outcomes[0].state, 'failed')
  })
  test('B1 history undo cannot bypass new category protection', async t => {
    const f = await setup(t)
    assert.ok((await category(f)).ok)
    await f.apply()
    const p = f.chat.get().plan
    f.chat.choose({ kind: 'chat' })
    protect(f, 'categories', 4)
    await f.chat.reopen(p)
    await confirm(f, 'undo')
    assert.equal(f.chat.get().plan.state, 'applied')
    assert.equal(f.chat.get().error, 'conflict')
  })
  test('B1 new protection between plan and confirmation prevents layout apply', async t => {
    const f = await setup(t)
    assert.ok((await clock(f)).ok)
    protect(f, 'widgets', 4)
    await confirm(f)
    assert.equal(f.chat.get().error, 'conflict')
    assert.equal(
      (await f.layout()).items.some(i => i.label === 'Clock'),
      false
    )
  })
  test('B1 protection after a setting write blocks the next write and compensation; request manual verification', async t => {
    const f = await setup(t)
    f.chat.choose({ kind: 'settings' })
    const { turn, call } = await f.begin('调整设置')
    const result = await call('settings.plan', {
      changes: [
        { op: 'set', key: 'themeMode', value: 'dark' },
        { op: 'set', key: 'iconSize', value: 'small' },
      ],
    })
    assert.ok(result.ok, JSON.stringify(result))
    await turn.finish(true)
    const writes = []
    f.fixture.observe = (cmd, a) => {
      if (cmd === 'plugin:store|set') {
        writes.push(a.key)
        protect(f, 'settings', 4)
      }
    }
    await confirm(f)
    assert.equal(writes.length, 1)
    assert.equal(f.chat.get().plan.state, 'partial')
    assert.ok(f.chat.get().plan.outcomes.some(o => o.state === 'manual'))
  })
  test('B1 remember: revoked inside category lock after version read leaves CAS and cache untouched', async t => {
    const f = await setup(t),
      user = { entries: [], deletedBuiltinNames: [], revision: 0 }
    let guards = 0,
      notices = 0
    const off = f.webSettings.subscribe(() => notices++)
    const result = await f.webSettings.remember('Steam', 'Dev', user, async () => {
      if (++guards === 2) throw Error('conflict')
    })
    off()
    assert.equal(guards, 2)
    assert.equal(result.reason, 'conflict')
    assert.equal(notices, 0)
    assert.equal(f.ipc.includes('set_layout_payload'), false)
  })
  test('B1 protected original never loads; category memory requires live evidence and current permission', async t => {
    const f = await setup(t)
    protect(f, 'theme')
    f.chat.choose({ kind: 'settings' }, { original: true })
    await assert.rejects(f.begin())
    assert.ok(!f.ipc.includes('load_background_original'))
    const item = { id: 'dev', name: 'Dev' },
      panel = {
        request: {
          context: {
            mode: 'collaborate',
            baseline: '3:test',
            scope: { allowedIds: ['steam'], protectedIds: [], operations: ['web.lookup'] },
          },
          signal: new AbortController().signal,
        },
        task: { live: () => true, evidence: () => [{ product: 'Steam', objectIds: ['steam'] }] },
        categories: [item],
      }
    await rememberGuard(panel, 'Steam', item, async () => true)
    await assert.rejects(rememberGuard(panel, 'Other', item, async () => true))
    await assert.rejects(
      rememberGuard(panel, 'Steam', item, async () => {
        protect(f, 'categories')
        return true
      })
    )
  })
  test('B1 hotseat-only change is a Dock impact, irrespective of capability summaries', () => {
    const original = {
      items: [{ type: 'icon', key: 'a' }],
      slots: [],
      dockKeys: ['a'],
      hotseatEntries: [{ kind: 'item', id: 'a' }],
    }
    const draft = { ...original, hotseatEntries: [null, { kind: 'item', id: 'a' }] }
    assert.ok(
      changedLayoutImpacts({ original, draft, mode: 'paged' }).some(i => i.topics.includes('dock'))
    )
  })
}
