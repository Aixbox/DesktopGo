import assert from 'node:assert/strict'
import test from 'node:test'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { createRunningAppMonitor } from './runningAppMonitor.ts'
import { createRunningAppReader } from './runningAppStatusService.ts'

const visible = { revision: 'a', states: { example: 'foreground' }, covered: false }
const drain = () => new Promise(setImmediate)

function harness(read = async () => visible) {
  const calls = [],
    updates = [],
    timers = new Map()
  let seq = 0,
    time = 0
  const clock = {
    setTimeout(fn, ms) {
      timers.set(++seq, { fn, at: time + ms })
      return seq
    },
    clearTimeout(id) {
      timers.delete(id)
    },
  }
  const monitor = createRunningAppMonitor(
    fast => {
      calls.push([time, fast])
      return read(fast)
    },
    states => updates.push(states),
    clock,
    () => time
  )
  async function advance(ms) {
    const end = time + ms
    while (timers.size) {
      assert.equal(timers.size, 1)
      const [id, next] = timers.entries().next().value
      if (next.at > end) break
      timers.delete(id)
      time = next.at
      next.fn()
      await drain()
    }
    time = end
  }
  return { monitor, advance, calls, updates, timers }
}

test('idle, covered and hidden windows use different budgets and interaction restores fast updates', async () => {
  for (const [covered, count] of [
    [false, 15],
    [true, 6],
  ]) {
    const h = harness(async () => ({ ...visible, covered }))
    h.monitor.show()
    await h.advance(119999)
    assert.equal(h.calls.length, count)
    h.monitor.interact()
    await h.advance(1600)
    assert.equal(h.calls.length, count + 2)
    h.monitor.hide()
    h.monitor.changed(false)
    await h.advance(600000)
    assert.equal(h.timers.size, 0)
    assert.equal(h.calls.length, count + 2)
    h.monitor.show()
    await h.advance(0)
    assert.equal(h.calls.length, count + 3)
    h.monitor.dispose()
    assert.equal(h.timers.size, 0)
  }
})

test('foreground notifications coalesce and request only the new foreground until the snapshot ages', async () => {
  const h = harness()
  h.monitor.show()
  await h.advance(0)
  for (let i = 0; i < 40; i++) h.monitor.changed(false)
  await h.advance(100)
  assert.deepEqual(h.calls, [
    [0, false],
    [100, true],
  ])
  h.monitor.changed(true)
  await h.advance(250)
  assert.deepEqual(h.calls.at(-1), [350, false])
})

test('hide drops a late result and a failed scan can retry without overlapping requests', async () => {
  const pending = Promise.withResolvers()
  const queue = [
    () => pending.promise,
    async () => {
      throw new Error('temporary')
    },
    async () => visible,
  ]
  const h = harness(() => queue.shift()())
  h.monitor.show()
  await h.advance(0)
  h.monitor.changed(true)
  await h.advance(4000)
  assert.equal(h.calls.length, 1)
  h.monitor.hide()
  pending.resolve(visible)
  await drain()
  assert.deepEqual(h.updates, [])
  assert.equal(h.timers.size, 0)
  h.monitor.show()
  await h.advance(8000)
  assert.deepEqual(h.updates, [visible.states])
})

test('only the initial request and a stale session retry send the application list', async t => {
  const previous = globalThis.window
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    globalThis.window = previous
  })
  const requests = []
  mockIPC((cmd, args) => {
    assert.equal(cmd, 'get_running_app_states')
    requests.push(args)
    if (requests.length === 3) throw new Error('stale session')
    return visible
  })
  const apps = [{ id: 'example', path: 'C:\\Apps\\a.exe', target_path: '' }]
  const read = createRunningAppReader(apps)
  await read(false)
  await read(true)
  await assert.rejects(read(false))
  await read(false)
  assert.deepEqual(
    requests.map(r => r.apps),
    [apps, undefined, undefined, apps]
  )
  assert.equal(requests[1].revision, visible.revision)
})

test('a rapid hide/show rejects the pre-hide scan and immediately schedules a new result', async () => {
  const pending = Promise.withResolvers()
  let first = true
  const h = harness(() => {
    if (!first) return Promise.resolve(visible)
    first = false
    return pending.promise
  })
  h.monitor.show()
  await h.advance(0)
  h.monitor.hide()
  h.monitor.show()
  pending.resolve({ ...visible, states: {} })
  await drain()
  await h.advance(100)
  assert.deepEqual(h.updates, [visible.states])
  h.monitor.dispose()
})
