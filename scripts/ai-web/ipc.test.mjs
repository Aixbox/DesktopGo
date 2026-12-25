import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createWebSettings, defaults, nativeRuntime } from '../../src/components/ai/web/settings.ts'

test('W11 nativeRuntime uses registered commands, structured products and matching cancellation', async t => {
  const source = readFileSync(new URL('../../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  const handler = source.split('tauri::generate_handler![')[1].split('])')[0]
  const calls = []
  let status = { verified: false, keyConfigured: true }
  let finish
  t.after(() => {
    delete globalThis.window
  })
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke(cmd, args) {
        calls.push({ cmd, args })
        if (cmd === 'ai_web_status') return Promise.resolve(status)
        if (cmd === 'ai_web_search')
          return new Promise(resolve => {
            finish = resolve
          })
        if (cmd === 'ai_web_cancel') finish({ sent: false, error: 'cancelled', hits: [] })
        return Promise.resolve()
      },
    },
  }
  const settings = createWebSettings({ getItem: () => null })
  assert.equal((await settings.status()).available, false)
  status = { verified: true, keyConfigured: false }
  assert.equal((await settings.status()).available, false)
  status = { verified: true, keyConfigured: true }
  const ready = await settings.status()
  assert.equal(ready.available, true)
  assert.equal(ready.mode, 'off')
  const abort = new AbortController()
  const pending = nativeRuntime.search('DBeaver', defaults, abort.signal)
  abort.abort()
  assert.equal((await pending).error, 'cancelled')
  await nativeRuntime.search('DBeaver', defaults, abort.signal)
  assert.deepEqual(
    calls.map(call => call.cmd),
    ['ai_web_status', 'ai_web_status', 'ai_web_status', 'ai_web_search', 'ai_web_cancel']
  )
  const { id } = calls[3].args
  assert.match(id, /^[a-f0-9-]{36}$/)
  assert.deepEqual(calls[3].args, {
    id,
    product: { name: 'DBeaver', review: null },
    count: 3,
    timeoutMs: 8000,
  })
  assert.deepEqual(calls[4].args, { id })
  for (const { cmd } of calls) assert.equal(handler.split(`agent::web::${cmd},`).length, 2)
})
