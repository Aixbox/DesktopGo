import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks'
import { openPathPicker } from './pathPicker.ts'

function mockPicker(t, handle) {
  const previous = globalThis.window
  globalThis.window = { crypto: globalThis.crypto }
  mockIPC(handle)
  t.after(() => {
    clearMocks()
    globalThis.window = previous
  })
  return (label, sep = '\\') => {
    mockWindows(label)
    window.__TAURI_INTERNALS__.plugins = { path: { sep } }
  }
}

test('all main-window pickers route through the Windows owner check', () => {
  for (const path of [
    '../components/icons/AddIconDialog.tsx',
    '../components/hidden-icons/HiddenEntryEditor.tsx',
    './importedFilesDirectory.ts',
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8')
    assert.match(source, /import \{ openPathPicker \}/)
    assert.doesNotMatch(source, /@tauri-apps\/plugin-dialog/)
  }
})

test('a cancelled or failed Windows main selection never retries with the plugin owner', async t => {
  const calls = []
  const select = mockPicker(t, (command, { options }) => {
    calls.push([command, options])
    if (calls.length === 1) throw new Error('picker unavailable')
    return calls.length === 2 ? null : 'D:/image.png'
  })
  select('main')
  const folder = { directory: true, title: '选择工作目录' }
  const file = {
    multiple: false,
    filters: [{ name: '图标', extensions: ['png', 'ico'] }],
    defaultPath: 'D:/image.png',
  }
  await assert.rejects(openPathPicker(folder), /picker unavailable/)
  assert.equal(await openPathPicker(folder), null)
  assert.equal(await openPathPicker(file), 'D:/image.png')
  assert.deepEqual(
    calls,
    [folder, folder, file].map(options => ['pick_main_path', options])
  )
})

test('settings and non-Windows launchpads keep the plugin picker and options', async t => {
  const options = { title: '选择目录', directory: true }
  const select = mockPicker(t, (command, args) => {
    assert.equal(command, 'plugin:dialog|open')
    assert.deepEqual(args.options, options)
    return 'D:/Imports'
  })
  select('settings')
  assert.equal(await openPathPicker(options), 'D:/Imports')
  select('main', '/')
  assert.equal(await openPathPicker(options), 'D:/Imports')
})
