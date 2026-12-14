import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDropLandingKeyframes, DROP_LANDING_DURATION_MS } from '../domain/dropLandingMotion.ts'
import {
  animateDropImpactNodes,
  buildDropImpactPoses,
  resolveDropImpactStrength,
  resolveOuterDropImpactTarget,
} from './dropImpactMotion.ts'

function readPose(frame) {
  const values = frame.transform.match(/translate3d\((.*)px, (.*)px, 0\) scale\((.*), (.*)\)/)
  const [left, top, width, height] = values.slice(1).map(Number)
  return { left, top, width, height }
}

test('the released icon compresses, lifts and settles even at zero travel or at edit scale', () => {
  for (const endScale of [1, 0.97, 0.4]) {
    const frames = buildDropLandingKeyframes({ deltaX: 0, deltaY: 0, startScale: 0.82, endScale })
    const [start, contact, rebound, settle, end] = frames.map(readPose)
    assert.deepEqual(start, { left: 0, top: 0, width: 0.82, height: 0.82 })
    assert.ok(contact.height < 0.9 * endScale && contact.width > endScale)
    assert.ok(rebound.height > 1.05 * endScale && rebound.width < endScale)
    assert.ok(contact.top - rebound.top >= 5 * endScale)
    assert.ok(settle.top > 0 && settle.top < contact.top)
    assert.ok(settle.height > contact.height && settle.height < endScale)
    assert.deepEqual(end, { left: 0, top: 0, width: endScale, height: endScale })
    for (const [index, frame] of frames.slice(1).entries()) {
      assert.ok((frame.offset - frames[index].offset) * DROP_LANDING_DURATION_MS >= 80)
    }
  }
})

test('release overshoot follows the approach direction but stays bounded across the screen', () => {
  for (const deltaX of [-1600, -36, 36, 1600]) {
    const frames = buildDropLandingKeyframes({ deltaX, deltaY: 0 })
    const [start, contact, rebound, settle, end] = frames.map(readPose)
    assert.equal(start.left, deltaX)
    assert.ok(contact.left * deltaX < 0)
    assert.ok(Math.abs(contact.left) <= 7)
    assert.ok(rebound.left * deltaX > 0 && Math.abs(rebound.left) < Math.abs(contact.left))
    assert.ok(settle.left * deltaX < 0 && Math.abs(settle.left) < Math.abs(rebound.left))
    assert.equal(end.left, 0)
  }
})

test('the impact wave skips the released selection and hidden folder sources', () => {
  const node = {
    classList: { contains: () => false },
    getBoundingClientRect: () => ({ left: 100, top: 30, width: 96, height: 110 }),
    animate: () => assert.fail('the impact must not replay the landing'),
  }
  animateDropImpactNodes({
    nodes: new Map([
      ['source', node],
      ['follower', node],
      ['hidden', { ...node, classList: { contains: name => name === 'opacity-0' } }],
    ]),
    animations: new Map(),
    previousPositions: null,
    impact: { itemId: 'source', targetId: 'source' },
    landingIds: ['source', 'follower'],
    itemWidth: 96,
    itemHeight: 110,
    gridGap: 8,
    reducedMotion: false,
  })
})

test('drop impact strength fades smoothly with distance', () => {
  assert.equal(resolveDropImpactStrength(0, 100), 1)
  assert.equal(resolveDropImpactStrength(100, 100), 0)
  assert.ok(resolveDropImpactStrength(25, 100) > resolveDropImpactStrength(75, 100))
})

test('drop impact keyframes include a squash, rebound, and settled shape', () => {
  const keyframes = buildDropImpactPoses({
    deltaX: 72,
    deltaY: 0,
    radialOffsetX: 3,
    strength: 1,
  })

  assert.equal(keyframes.length, 5)
  assert.ok(keyframes[1].scaleX < 1 && keyframes[1].scaleY > 1)
  assert.ok(keyframes[2].scaleX > 1 && keyframes[2].scaleY < 1)
  assert.deepEqual(keyframes[4], { offset: 1, left: 0, top: 0, scaleX: 1, scaleY: 1, rotation: 0 })
})

test('drop impact centers on the landed item after a reorder', () => {
  assert.deepEqual(
    resolveOuterDropImpactTarget({
      context: 'outer',
      draggingId: 'dragged',
      previewSlotIndex: 4,
      folderPreviewTargetId: null,
      hoverTargetId: 'neighbor',
    }),
    { itemId: 'dragged', targetId: 'dragged' }
  )
})

test('drop impact centers on the folder preview target when merging', () => {
  assert.deepEqual(
    resolveOuterDropImpactTarget({
      context: 'outer',
      draggingId: 'dragged',
      previewSlotIndex: 3,
      folderPreviewTargetId: 'folder-target',
      hoverTargetId: 'folder-target',
    }),
    { itemId: 'dragged', targetId: 'folder-target' }
  )
})

test('drop impact is skipped when the drag has no resolved landing slot', () => {
  assert.equal(
    resolveOuterDropImpactTarget({
      context: 'outer',
      draggingId: 'dragged',
      previewSlotIndex: null,
      folderPreviewTargetId: null,
      hoverTargetId: null,
    }),
    null
  )
})
