import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldOpenCustomIconContextMenu } from './iconContextMenu.ts'

for (const mode of ['custom', 'system']) {
  test(mode + ' menu is inverted once for any combination of Shift, Ctrl and Alt', () => {
    for (let mask = 0; mask < 8; mask++) {
      const event = { shiftKey: !!(mask & 1), ctrlKey: !!(mask & 2), altKey: !!(mask & 4) }
      assert.equal(
        shouldOpenCustomIconContextMenu(mode, event),
        mask === 0 ? mode === 'custom' : mode === 'system',
        JSON.stringify(event)
      )
    }
  })
}
