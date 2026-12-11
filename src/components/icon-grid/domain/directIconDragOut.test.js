import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getDragOutOrigin } from './directIconDragOut.ts'

const tile = { left: 40, top: 10, width: 80, height: 50 }
const pointer = { pointerId: 3, pointerType: 'mouse', isPrimary: true, clientX: 60, clientY: 20 }
const icon = { kind: 'icon', icon: { id: 'file', drag_out_kind: 'file' } }

test('a primary workspace mouse press identifies the file and its starting point', () => {
  const first = getDragOutOrigin('outer', icon, pointer, tile)
  const second = getDragOutOrigin('outer', icon, pointer, tile)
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

test('other containers, unsupported entries and other pointer types retain existing gestures', () => {
  for (const context of ['dock', 'folder']) {
    assert.equal(getDragOutOrigin(context, icon, pointer, tile), undefined)
  }
  for (const entry of [undefined, { kind: 'folder' }, { kind: 'icon', icon: {} }]) {
    assert.equal(getDragOutOrigin('outer', entry, pointer, tile), undefined)
  }
  for (const props of [{ pointerType: 'touch' }, { pointerType: 'pen' }, { isPrimary: false }]) {
    assert.equal(getDragOutOrigin('outer', icon, { ...pointer, ...props }, tile), undefined)
  }
})
