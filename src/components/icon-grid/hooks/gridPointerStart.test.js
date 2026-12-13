import assert from 'node:assert/strict'
import test from 'node:test'
import { getDragOutOrigin } from '../domain/directIconDragOut.ts'
import { armGridPointerDrag } from './gridPointerStart.ts'

const file = { kind: 'icon', key: 'desktop:doc', icon: { id: 'doc', drag_out_kind: 'file' } }
const folder = { kind: 'folder', id: 'work', children: [file] }
const tile = {
  querySelector: () => null,
  getBoundingClientRect: () => ({ left: 10, top: 20, width: 60, height: 80 }),
}
const press = {
  currentTarget: tile,
  button: 0,
  pointerType: 'mouse',
  pointerId: 1,
  isPrimary: true,
  clientX: 40,
  clientY: 60,
}

test('grid, Dock and folder presses drag the file id, never a layout key or virtual folder', t => {
  const previous = globalThis.window
  globalThis.window = { setTimeout: () => 1 }
  t.after(() => {
    globalThis.window = previous
  })
  const items = new Map([['folder:work', folder]])
  const pendingRef = { current: null }
  const handlers = {
    armPointerControllerSession() {},
    prepareDragOut: (item, event, rect) => ({
      dragOutOrigin: getDragOutOrigin(item, event, rect),
      captureTarget: tile,
    }),
    itemById: items,
    pendingRef,
    pendingPointerCaptureTargetRef: {},
    dragOriginFocusRef: {},
    timerRef: {},
    clearTimer() {},
    longPressMs: 300,
  }
  armGridPointerDrag(handlers, press, { context: 'outer', itemId: 'folder:work' })
  assert.equal(pendingRef.current.dragOutOrigin, undefined)
  armGridPointerDrag(handlers, press, {
    context: 'folder',
    sourceFolderId: 'work',
    itemId: file.key,
  })
  assert.equal(pendingRef.current.dragOutOrigin.iconId, 'doc')
  assert.equal(pendingRef.current.sourceFolderId, 'work')
  items.set(file.key, file)
  for (const context of ['dock', 'outer']) {
    const source = { context, itemId: file.key }
    armGridPointerDrag(handlers, press, source)
    assert.equal(pendingRef.current.dragOutOrigin.iconId, 'doc')
    assert.equal(pendingRef.current.activateOnMove, true)
    armGridPointerDrag(handlers, { ...press, pointerType: 'touch' }, source)
    assert.equal(pendingRef.current.dragOutOrigin, undefined)
    assert.equal(pendingRef.current.activateOnMove, false)
  }
})
