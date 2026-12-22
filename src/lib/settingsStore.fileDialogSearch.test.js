import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'

test('file dialog companion search is managed, validated and disabled by default', async () => {
  const source = await readFile(new URL('./settingsStore.ts', import.meta.url), 'utf8')

  assert.match(source, /'fileDialogSearchEnabled'/)
  assert.match(source, /fileDialogSearchEnabled: false/)
  assert.match(
    source,
    /fileDialogSearchEnabled: \(value\): value is boolean => typeof value === 'boolean'/
  )
})
