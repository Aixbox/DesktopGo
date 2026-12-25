import test from 'node:test'
import assert from 'node:assert/strict'
import { confirmUnchanged } from './confirm.ts'

for (const name of ['session and undo journal', 'memory rules and history']) {
  test(`${name}: wait for literal true; reject stale approvals, failed reads and dismissed dialogs`, async () => {
    const snapshot = { revision: 1, id: 'first' }
    const read = async () => ({ ...snapshot })
    let writes = 0,
      current = true
    const attempt = async (ask, refresh = read) => {
      if (await confirmUnchanged(name, snapshot, refresh, () => current, ask)) writes++
    }
    const pending = Promise.withResolvers()
    const run = attempt(() => pending.promise)
    await new Promise(setImmediate)
    assert.equal(writes, 0)
    pending.resolve(false)
    await run
    for (const value of [null, undefined, 'true', 1, {}, false]) await attempt(async () => value)
    await attempt(async () => {
      throw Error('dialog error')
    })
    await attempt(
      async () => true,
      async () => {
        throw Error('read failed')
      }
    )
    await attempt(
      async () => true,
      async () => ({ ...snapshot, revision: 2 })
    )
    await attempt(
      async () => true,
      async () => {
        current = false
        return snapshot
      }
    )
    assert.equal(writes, 0)
    current = true
    const late = Promise.withResolvers(),
      stale = attempt(() => late.promise)
    current = false
    late.resolve(true)
    await stale
    assert.equal(writes, 0)
    current = true
    await attempt(async () => true)
    assert.equal(writes, 1)
  })
}
