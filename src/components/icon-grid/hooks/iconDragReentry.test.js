import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, pointer } from './mousePageSwipeFixture.js'
import { createDragOutFixture } from './dragOutFixture.js'
import { usePagedDragStarter } from './usePagedDragStarter.ts'
import { useScrollableDragStarter } from '../scroll/useScrollableDragStarter.ts'
import { usePagedDragMoveProcessor } from './usePagedDragMoveProcessor.ts'
import { useScrollableDragMoveProcessor } from '../scroll/useScrollableDragMoveProcessor.ts'
import { applyOuterDropFromSession } from '../domain/dropPolicy.ts'

const ref = current => ({ current })
const noop = () => {}

// Use the real starters, preview processors and drop policy with a one-row grid.
async function grid(t, mode = 'paged') {
  const h = createDragOutFixture(fixture, t)
  await new Promise(setImmediate)
  h.window.devicePixelRatio = 1.5
  const { controller, viewport } = h
  viewport.isConnected = true
  const items = ['file', 'other'].map(key => ({ kind: 'icon', key, icon: { id: key } }))
  const slots = ['file', 'other', null, null, null]
  const commits = []
  const dragRef = controller.dragRef
  const publish = state => {
    dragRef.current = state
  }
  const nearest = state => Math.floor(state.pointerX / 100)
  const runtime = {
    dragRef,
    columns: 5,
    pageSizeRef: ref(5),
    itemsRef: ref(items),
    itemById: new Map(items.map(item => [item.key, item])),
    outerSlotsRef: ref(slots),
    tileRefs: ref(new Map()),
    dockItemRefs: ref(new Map()),
    folderTileRefs: ref(new Map()),
    dragStartedInFolderRef: ref(false),
    enteredFolderContentRef: ref(false),
    outerDwellIntentRef: ref(null),
    compactOuterDragBaseOrderRef: ref(null),
    compactOuterDragBaseWithoutDraggingRef: ref(null),
    compactOuterPreviewItemsRef: ref(null),
    compactOuterPreviewResultRef: ref(null),
    pendingPointerCaptureTargetRef: h.pendingPointerCaptureTargetRef,
    dragPointerCaptureTargetRef: ref(null),
    clearTimer: noop,
    clearPending: controller.clearPendingFnRef.current,
    clearOuterDwellTimer: noop,
    clearFolderAutoOpenTimer: noop,
    clearFolderExitTimer: noop,
    resetDropVisuals: noop,
    resolveOuterItemsForLayout: () => items,
    resolvePagedOuterTopLevelOrder: () => slots,
    resolveActiveScrollGroupOrder: () => null,
    resolveTopLevelContextAtPoint: () => 'outer',
    maybeHandleOuterEdgeSwitch: () => false,
    isDraggingFromDock: () => false,
    resolveRawOuterCellIndex: nearest,
    resolveCandidateAnchorIndexByContext: nearest,
    resolveNearestSlotIndexByContext: nearest,
    findTopLevelMaxOverlapHit: () => null,
    commitDragState: publish,
    publishMoveDragState: publish,
  }
  const begin = mode === 'paged' ? usePagedDragStarter : useScrollableDragStarter
  const move = mode === 'paged' ? usePagedDragMoveProcessor : useScrollableDragMoveProcessor
  controller.beginDragFnRef.current = begin(runtime)
  controller.onDragMoveFnRef.current = controller.flushDragMoveFnRef.current = move(runtime)
  const finish = controller.finishDragFnRef.current
  controller.finishDragFnRef.current = id => {
    commits.push(
      applyOuterDropFromSession({
        base: items,
        sourceSlots: slots,
        session: dragRef.current,
        pageSize: 5,
        columns: 5,
        resolveNearestSlotIndexByContext: nearest,
      }).slots
    )
    finish(id)
  }
  h.render()
  h.press()
  return { ...h, dragRef, commits }
}

for (const mode of ['paged', 'scroll']) {
  test(
    mode + ': returning from OLE immediately previews, follows and drops the original icon once',
    async t => {
      const h = await grid(t, mode)
      h.move(240)
      h.move(-1)
      assert.equal(h.dragRef.current, null)
      h.complete({ reentered: [480, 300] })
      const state = h.dragRef.current
      assert.equal(state.draggingId, 'file')
      assert.deepEqual([state.offsetX, state.offsetY], [20, 20])
      assert.deepEqual([state.pointerX, state.pointerY, state.previewSlotIndex], [320, 200, 3])
      const watch = h.latestWatch()
      assert.ok(watch.resumed)
      assert.notEqual(watch.token, h.candidate().token)
      h.notice(h.candidate())
      h.move(420)
      assert.equal(h.dragRef.current.previewSlotIndex, 4)
      h.up(420)
      h.notice({ ...watch, action: { release: [300, 300] } })
      assert.deepEqual(h.commits, [[null, 'other', null, null, 'file']])
      assert.equal(h.dragRef.current, null)
      assert.equal(h.viewport.hasPointerCapture(1), false)
    }
  )
}

test('a quick release before the reentry reply uses the release position without another move', async t => {
  const h = await grid(t)
  h.move(-1)
  h.up(420)
  assert.deepEqual(h.commits, [])
  h.complete({ reentered: [330, 300] })
  h.elapseLongPress()
  assert.deepEqual(h.commits, [[null, 'other', null, null, 'file']])
  assert.equal(h.dragRef.current, null)
})

test('the native release completes a resumed drag when WebView loses capture', async t => {
  const h = await grid(t)
  h.move(-1)
  h.complete({ reentered: [330, 300] })
  h.viewport.releasePointerCapture(1)
  h.window.emit('lostpointercapture', pointer())
  h.notice({ ...h.latestWatch(), action: { release: [480, 300] } })
  h.up(420)
  assert.deepEqual(h.commits, [[null, 'other', null, 'file', null]])
})

test('repeated departures on one press can still end with an external drop', async t => {
  const h = await grid(t)
  h.move(-1)
  h.complete({ reentered: [330, 300] })
  const old = h.latestWatch()
  h.notice({ ...old, action: 'exit' })
  h.complete({ reentered: [480, 300] })
  h.notice({ ...old, action: { release: [480, 300] } })
  h.move(1001)
  h.complete('retained')
  h.up(1001)
  assert.deepEqual(h.order, ['OLE', 'cancel layout', 'OLE', 'cancel layout', 'OLE'])
  assert.deepEqual(h.commits, [])
  assert.equal(h.dragRef.current, null)
})

for (const reason of [
  'cancelled',
  'Escape',
  'pointercancel',
  'outside',
  'replaced',
  'disabled',
  'disableAfterReturn',
  'nativeCancel',
]) {
  test(reason + ' disarms late reentry and release events', async t => {
    const h = await grid(t)
    h.move(-1)
    if (reason === 'replaced') h.window.emit('pointerdown', pointer())
    if (reason === 'disabled') h.setEnabled(false)
    h.complete(reason === 'cancelled' ? 'cancelled' : { reentered: [480, 300] })
    if (reason === 'Escape') h.window.emit('keydown', pointer({ key: 'Escape' }))
    if (reason === 'pointercancel') h.window.emit('pointercancel', pointer())
    if (reason === 'outside') h.up(-10)
    if (reason === 'disableAfterReturn') h.setEnabled(false)
    if (reason === 'nativeCancel') h.notice({ ...h.latestWatch(), action: 'cancel' })
    h.notice({ ...h.latestWatch(), action: { release: [330, 300] } })
    h.up(420)
    assert.equal(h.dragRef.current, null)
    assert.equal(h.viewport.hasPointerCapture(1), false)
    assert.deepEqual(h.commits, [])
  })
}
