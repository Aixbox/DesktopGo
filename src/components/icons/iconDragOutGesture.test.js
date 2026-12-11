import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasDragOutTravel } from './iconDragOutGesture.ts'

test('native drag requires primary-button travel and ignores ordinary clicks', () => {
  const start = { x: 10, y: 10 }
  assert.equal(hasDragOutTravel(start, { clientX: 13, clientY: 13, buttons: 1 }), false)
  assert.equal(hasDragOutTravel(start, { clientX: 13, clientY: 14, buttons: 1 }), true)
  assert.equal(hasDragOutTravel(start, { clientX: 50, clientY: 40, buttons: 0 }), false)
  assert.equal(hasDragOutTravel(start, { clientX: 50, clientY: 40, buttons: 2 }), false)
})
