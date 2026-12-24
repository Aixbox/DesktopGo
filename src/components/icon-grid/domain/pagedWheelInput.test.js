import test from 'node:test'
import assert from 'node:assert/strict'
import { accumulatePagedWheelInput } from './pagedWheelInput.ts'
import { getPrimaryWheelDelta } from './wheelPagePolicy.ts'

function requests(deltas, interval, deltaMode = 0) {
  let sequence = null
  const steps = []
  for (const [i, value] of deltas.entries()) {
    const timeStamp = Array.isArray(interval) ? interval[i] : i * interval
    const event = { deltaX: 0, deltaY: 0, deltaMode, timeStamp }
    if (typeof value === 'number') event.deltaY = value
    else Object.assign(event, value)
    const delta = getPrimaryWheelDelta(event, { clientWidth: 800, clientHeight: 600 })
    const result = accumulatePagedWheelInput(sequence, delta, event)
    sequence = result.sequence
    if (result.step) steps.push({ at: timeStamp, ...result.step })
  }
  return steps
}

test('paged input accumulates 70 pixels in one direction and consumes a large tick only once', () => {
  assert.deepEqual(requests([54, 15], 20), [])
  assert.deepEqual(requests([54, 15, 1], 20), [{ at: 40, direction: 1, pace: 'normal' }])
  assert.deepEqual(requests([69, -60, 20], 20), [])
  assert.deepEqual(requests([69, 5], 260), [])
  assert.deepEqual(requests([1200, 1, 1], 150), [{ at: 0, direction: 1, pace: 'normal' }])
})

for (const [interval, expected] of [
  [80, [0, 160, 320, 480]],
  [150, [0, 150, 300, 450, 600, 750, 900, 1050]],
  [250, [0, 250, 500, 750, 1000, 1250, 1500, 1750]],
]) {
  test(`eight WebView wheel ticks ${interval}ms apart accept ${expected.length} requests`, () => {
    const steps = requests(Array(8).fill(100), interval)
    assert.deepEqual(
      steps.map(s => s.at),
      expected
    )
    assert.equal(steps[0].pace, 'normal')
    assert.ok(steps.slice(1).every(s => s.pace === 'fast'))
  })
}

test('rejected ticks never extend the cooldown; reversal and a pause rearm immediately', () => {
  const steps = requests([120, 120, 120, 120, -120, -120], [0, 70, 149, 150, 160, 420])
  assert.deepEqual(steps, [
    { at: 0, direction: 1, pace: 'normal' },
    { at: 150, direction: 1, pace: 'fast' },
    { at: 160, direction: -1, pace: 'normal' },
    { at: 420, direction: -1, pace: 'normal' },
  ])
})

test('line, page, high resolution and horizontal detents repeat across both axes', () => {
  for (const [value, mode] of [
    [-3, 1],
    [-1, 2],
    [{ deltaX: -120, deltaY: 4 }, 0],
  ]) {
    const steps = requests(Array(8).fill(value), 80, mode)
    assert.deepEqual(
      steps.map(s => s.direction),
      [-1, -1, -1, -1]
    )
  }
  assert.deepEqual(
    requests(Array(12).fill(25), 60).map(s => s.at),
    [120, 300, 480, 660]
  )
  assert.deepEqual(
    requests([2, 100, 100, 100], 80).map(s => s.at),
    [80, 240]
  )
  assert.deepEqual(
    requests([100, -1, 100], 80).map(s => s.at),
    [0, 160]
  )
  assert.deepEqual(
    requests([240, 100, 120, 100, 120], 80).map(s => s.at),
    [0, 160, 320]
  )
  assert.equal(requests([120, 100, 120, 100], 150).length, 4)
})

test('a trackpad swipe stays spent through dense pixels, decay, and direction jitter', () => {
  for (const [deltas, interval] of [
    [Array(60).fill(9), 12],
    [[3, 10, 19, 39, 66, 105, 120, 112, 95, 86, -1, 82, 65, 53, 41, 32, 20, 12, 5, 2], 20],
    [[100, 94, 90, -1, 78, 70, 60, 50, 30, 10, 5], 50],
    [[15, 30, 45, 110, 120, 106, 90, 68, 55, 35, 12, 3], 50],
    [[100, 97, 89, 78, 72, 61, 42, 30, -1, 23, 22, 16, 10, 5, 2, 1], 50],
    [[90, ...Array.from({ length: 20 }, (_, i) => 48 - 2 * i)], 50],
  ]) {
    assert.equal(requests(deltas, interval).length, 1)
    const horizontal = deltas.map(delta => ({ deltaX: -delta, deltaY: 0.5 }))
    assert.deepEqual(
      requests(horizontal, interval).map(s => s.direction),
      [-1]
    )
  }
})
