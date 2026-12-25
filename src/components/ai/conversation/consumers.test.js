import assert from 'node:assert/strict'
import test from 'node:test'
import { renderModule } from '../renderAiTestModule.js'
import * as catalog from '../settings/catalog.ts'
import * as query from '../settings/query.ts'

function channels() {
  const ports = new Set(),
    timers = new Map()
  class Channel {
    constructor() {
      ports.add(this)
    }
    postMessage(data) {
      assert.ok(ports.has(this), 'must not post after disposal')
      for (const other of ports)
        if (other !== this) queueMicrotask(() => other.onmessage?.({ data }))
    }
    close() {
      ports.delete(this)
    }
  }
  const exports = renderModule(
    './conversation/consumers.ts',
    { '../settings/catalog': catalog, '../settings/query': query },
    {
      BroadcastChannel: Channel,
      crypto: globalThis.crypto,
      setTimeout(fn) {
        timers.set(fn, fn)
        return fn
      },
      clearTimeout(fn) {
        timers.delete(fn)
      },
    }
  )
  return { ...exports, ports, expire: () => [...timers].forEach(([fn]) => fn()) }
}
test('W05 mounted consumer observes only real store, waits for refresh, ignores duplicate/late messages and never acknowledges preview', async () => {
  const c = channels(),
    gate = Promise.withResolvers()
  let hydrated = 0,
    active = true,
    preview = false
  const state = {
    iconSize: 'medium',
    launchpadGridViewMode: 'paged',
    async hydrateSettings() {
      hydrated++
      await gate.promise
      state.iconSize = 'small'
    },
  }
  const ui = c.mainConsumers(
    () => state,
    () => preview,
    () => active
  )
  const first = c.listenAssistantConsumers(ui)
  first()
  const stop = c.listenAssistantConsumers(ui)
  assert.equal(await c.assistantConsumers.effective('iconSize'), 'medium')
  assert.equal(hydrated, 0)
  assert.equal(await c.assistantConsumers.effective('launchpadGridViewMode'), 'paged')
  await assert.rejects(c.assistantConsumers.effective('themeAccentColor'), /unavailable/)
  let done = false
  const pending = c.assistantConsumers.refresh(['iconSize']).then(() => {
    done = true
  })
  await new Promise(setImmediate)
  assert.equal(done, false)
  assert.equal(hydrated, 1)
  gate.resolve()
  await pending
  assert.equal(await c.assistantConsumers.effective('iconSize'), 'small')
  const [receiver] = c.ports
  const event = { data: { id: 'again', keys: ['iconSize'], refresh: true } }
  await Promise.all([receiver.onmessage(event), receiver.onmessage(event)])
  assert.equal(hydrated, 2)
  preview = true
  const read = c.assistantConsumers.effective('iconSize')
  await new Promise(setImmediate)
  assert.equal(hydrated, 2)
  active = false
  stop()
  c.expire()
  await assert.rejects(read, /unavailable/)
  assert.equal(c.ports.size, 0)
})
