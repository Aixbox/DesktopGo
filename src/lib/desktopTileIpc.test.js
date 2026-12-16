import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { getDesktopTileEnabled, setDesktopTileEnabled } from './desktopTile.ts'

function mockCommands(t, handler) {
  const previousWindow = globalThis.window
  globalThis.window = { crypto: globalThis.crypto }
  mockIPC(handler)
  t.after(() => {
    clearMocks()
    globalThis.window = previousWindow
  })
}

test('acknowledging a switch does not complete the switch or a concurrent mode read', async t => {
  const requests = new Map()
  mockCommands(t, (command, args) => {
    requests.set(command, args)
  })
  const observed = []
  const change = setDesktopTileEnabled(false).then(mode => observed.push(['changed', mode]))
  const read = getDesktopTileEnabled().then(mode => observed.push(['read', mode]))
  await settle()
  assert.deepEqual(observed, [])
  const changeRequest = requests.get('set_desktop_tile_enabled')
  const readRequest = requests.get('get_desktop_tile_enabled')
  assert.equal(changeRequest.enabled, false)
  assert.equal(changeRequest.openQuickImport, false)
  assert.notEqual(changeRequest.onResult.id, readRequest.onResult.id)
  readRequest.onResult.onmessage({ Ok: false })
  await read
  assert.deepEqual(observed, [['read', false]])
  changeRequest.onResult.onmessage({ Ok: false })
  await change
  assert.deepEqual(observed, [
    ['read', false],
    ['changed', false],
  ])
})

test('onboarding can request quick import in a replacement window', async t => {
  mockCommands(t, (command, { enabled, openQuickImport, onResult }) => {
    assert.equal(command, 'set_desktop_tile_enabled')
    assert.equal(openQuickImport, true)
    onResult.onmessage({ Ok: enabled })
  })
  assert.equal(await setDesktopTileEnabled(true, true), true)
})

test('a surviving caller receives the native failure and can retry on a fresh channel', async t => {
  let attempts = 0
  mockCommands(t, (_command, { onResult }) => {
    const result = ++attempts === 1 ? { Err: 'attach failed' } : { Ok: true }
    onResult.onmessage(result)
  })
  await assert.rejects(setDesktopTileEnabled(true), /attach failed/)
  assert.equal(await setDesktopTileEnabled(true), true)
})

test('IPC rejection before acceptance propagates without waiting for a result', async t => {
  mockCommands(t, () => {
    throw new Error('command unavailable')
  })
  await assert.rejects(getDesktopTileEnabled(), /command unavailable/)
})
