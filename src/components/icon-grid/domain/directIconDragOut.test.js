import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getDragOutOrigin, outsideDragViewport } from './directIconDragOut.ts'

const tile = { left: 40, top: 10, width: 80, height: 50 }
const pointer = { pointerId: 3, pointerType: 'mouse', isPrimary: true, clientX: 60, clientY: 20 }
const icon = { kind: 'icon', icon: { id: 'file', drag_out_kind: 'file' } }

test('a primary workspace mouse press identifies the file and its starting point', () => {
  const first = getDragOutOrigin(icon, pointer, tile)
  const second = getDragOutOrigin(icon, pointer, tile)
  assert.notEqual(first.token, second.token)
  assert.deepEqual(
    { ...first, token: undefined },
    {
      iconId: 'file',
      pointerId: 3,
      x: 60,
      y: 20,
      anchorX: 0.25,
      anchorY: 0.2,
      token: undefined,
    }
  )
})

test('unsupported entries and other pointer types retain existing gestures', () => {
  for (const entry of [undefined, { kind: 'folder' }, { kind: 'icon', icon: {} }]) {
    assert.equal(getDragOutOrigin(entry, pointer, tile), undefined)
  }
  for (const props of [{ pointerType: 'touch' }, { pointerType: 'pen' }, { isPrimary: false }]) {
    assert.equal(getDragOutOrigin(icon, { ...pointer, ...props }, tile), undefined)
  }
})

test('captured pointer moves use the same exclusive edges as the Windows client area', () => {
  const outside = (clientX, clientY) => outsideDragViewport({ clientX, clientY }, 800, 600)
  assert.equal(outside(0, 0), false)
  assert.equal(outside(799.9, 599.9), false)
  for (const [x, y] of [
    [-1, 10],
    [800, 10],
    [10, -1],
    [10, 600],
  ]) {
    assert.equal(outside(x, y), true)
  }
  assert.equal(outsideDragViewport(pointer, 0, 0), false)
})
