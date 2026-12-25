import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { F1 } from '../contracts/tests/fixtures.ts'
import { readLayoutStrict, writePersistedLayout } from '../../icon-grid/services/layoutStore.ts'

const groups = layout => layout.scrollGroups.map(({ name, itemIds }) => [name, itemIds])
async function until(condition) {
  for (let n = 0; n < 200; n++) {
    if (condition()) return
    await delay(10)
  }
  assert.fail('Timed out waiting for preview or history event')
}
export function integrationFlow(setup) {
  test('P0-01 F1: preview drag, revise, submit, restart conversation, undo both effects', async t => {
    const f = await setup(t, 'paged', F1.initial.paged)
    await writePersistedLayout(F1.initial.scroll, 'scroll', 0, false)
    const paged = await f.layout(),
      original = await readLayoutStrict('scroll')
    const { chat } = f
    chat.choose({ kind: 'all', layoutMode: 'scroll' })
    const first = await f.begin('切到侧栏，开发工具、游戏分开。深色主题，小图标，不动固定栏。')
    const check = async (op, args, turn = first) => {
      const result = await turn.call(op, args)
      assert.ok(result.ok, `${op}: ${JSON.stringify(result)}`)
    }
    await check('settings.plan', {
      changes: F1.first.preview.settings.diffs.map(({ key, target }) => ({
        op: 'set',
        key,
        value: target,
      })),
    })
    await check('group.plan', {
      source: 'list',
      groups: F1.first.preview.draft.scrollGroups
        .slice(1)
        .map(({ name, itemIds }) => ({ name, itemIds })),
    })
    await first.turn.finish(true)
    const show = () => f.frames.findLast(e => e.action === 'show')
    const frame = show(),
      { ref, preview, seq, epoch } = frame
    assert.deepEqual(groups(preview.draft), groups(F1.first.preview.draft))
    const updated = preview.draft.scrollGroups.map((g, i) => ({
      ...g,
      itemIds: F1.dragged.preview.draft.scrollGroups[i].itemIds,
    }))
    const drag = {
      action: 'edit',
      ref,
      seq,
      epoch,
      edit: {
        ...ref,
        geometryKey: preview.measurement.geometryKey,
        layoutRevision: preview.layoutRevision,
        placements: [],
        groups: updated,
      },
    }
    f.notice(drag)
    await until(() => show().seq !== seq || chat.get().error)
    assert.equal(chat.get().error, undefined)
    assert.deepEqual(groups(show().preview.draft), groups(F1.dragged.preview.draft))
    f.notice(drag)
    const second = await f.begin('游戏改成娱乐，主题用原来的')
    await check('group.edit', { groupId: updated[2].id, name: '娱乐' }, second)
    await second.turn.finish(true)
    await chat.toggle(chat.get().plan.diffs.find(d => d.key === 'themeMode').id)
    assert.deepEqual(groups(show().preview.draft), groups(F1.final.preview.draft))
    assert.deepEqual(await readLayoutStrict('scroll'), original)
    assert.deepEqual(await f.layout(), paged)
    assert.equal(f.ipc.includes('plugin:store|set'), false)
    await f.apply()
    const next = f.restart()
    await until(() => next.get().history.length)
    const plan = next.get().history.find(p => p.planId === ref.planId)
    assert.equal(plan.state, 'applied')
    await next.reopen(plan)
    const live = await readLayoutStrict('scroll')
    assert.deepEqual(groups(live), groups(F1.final.preview.draft))
    assert.deepEqual(live.dockKeys, original.dockKeys)
    assert.deepEqual(live.items, original.items)
    assert.deepEqual(await f.layout(), paged)
    for (const [key, value] of Object.entries({
      ...F1.initial.settings,
      ...F1.final.preview.settings.target,
    })) {
      assert.equal(f.saved[key], value)
      assert.equal(f.state[key], value)
    }
    await next.review('undo')
    await next.confirm(next.get().plan, [])
    assert.equal(next.get().plan.state, 'undone', next.get().error)
    const restored = await readLayoutStrict('scroll')
    assert.deepEqual(restored.scrollGroups, original.scrollGroups)
    assert.deepEqual(restored.dockKeys, original.dockKeys)
    assert.deepEqual(await f.layout(), paged)
    for (const [key, value] of Object.entries(F1.initial.settings))
      assert.equal(f.saved[key], value)
  })
}
