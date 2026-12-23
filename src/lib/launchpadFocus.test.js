import assert from 'node:assert/strict'
import test from 'node:test'
import { focusLaunchpadSearchInput } from './launchpadFocus.ts'

test('launchpad open focus targets the mounted search input and leaves modal focus alone', () => {
  let focused = null
  const input = {
    focus: () => {
      focused = input
    },
  }
  const surface = {}
  const originalDocument = globalThis.document
  globalThis.document = {
    get activeElement() {
      return focused
    },
  }
  try {
    assert.equal(focusLaunchpadSearchInput(input, surface, false), true)
    assert.equal(focused, input)
    focused = null
    assert.equal(focusLaunchpadSearchInput(input, surface, true), false)
    assert.equal(focused, null)
    assert.equal(focusLaunchpadSearchInput(null, surface, false), false)
  } finally {
    if (originalDocument === undefined) delete globalThis.document
    else globalThis.document = originalDocument
  }
})
