import test from 'node:test'
import assert from 'node:assert/strict'
import {
  EDGE_PAGING,
  getEdgePageTarget,
  resolveEdgeDirection,
  quarticOut,
} from './edgePagingPolicy.ts'
import { createEdgePagingSession } from './edgePagingSession.ts'
import { pageSlideProgress, resolvePageSlideDuration } from './motionTokens.ts'
import { animatePageOffset, pageOffsetFrames } from '../views/pageTranslationMotion.ts'

const target = (page = 0, direction = 'right', session = 'drag1') => ({
  session,
  fromPage: page,
  toPage: page + (direction === 'right' ? 1 : -1),
  direction,
  createPage: false,
})
function harness() {
  let now = 0,
    serial = 0,
    selected = target(),
    rechecks = 0,
    prepares = 0
  const timers = new Map(),
    history = [],
    flips = []
  const runtime = {
    later(callback, delay) {
      const id = ++serial
      timers.set(id, { at: now + delay, callback })
      return id
    },
    cancel(id) {
      timers.delete(id)
    },
    resolve: () => selected,
    publish: state => history.push(state),
    prepare: () => {
      prepares++
    },
    flip: t => flips.push(t),
    recheck: () => {
      rechecks++
      session.update()
    },
  }
  const session = createEdgePagingSession(runtime)
  return {
    session,
    timers,
    flips,
    history,
    select(t) {
      selected = t
    },
    get rechecks() {
      return rechecks
    },
    get prepares() {
      return prepares
    },
    tick(ms) {
      const end = now + ms
      while (true) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        now = next[1].at
        timers.delete(next[0])
        next[1].callback()
      }
      now = end
    },
  }
}

test('edge alarms begin together: hint at 40 ms, switch at 400 ms; same-side movement does not reset', () => {
  const h = harness()
  assert.equal(h.session.update(), true)
  assert.equal(h.session.state().phase, 'pending')
  h.tick(39)
  assert.equal(h.session.state().phase, 'pending')
  h.tick(1)
  assert.equal(h.session.state().phase, 'peeking')
  h.tick(160)
  h.session.update()
  h.tick(199)
  assert.equal(h.flips.length, 0)
  h.tick(1)
  assert.equal(h.flips.length, 1)
  assert.equal(h.session.state().phase, 'paging')
  assert.equal(h.prepares, 1)
})

test('returning inside before either alarm cancels all pending effects', () => {
  for (const elapsed of [0, 39, 40, 399]) {
    const h = harness()
    h.session.update()
    h.tick(elapsed)
    h.select(null)
    assert.equal(h.session.update(), false)
    h.tick(1000)
    assert.equal(h.flips.length, 0)
    assert.equal(h.timers.size, 0)
    assert.equal(h.session.state().phase, 'idle')
  }
})

test('retarget after peek uses 200 ms; before peek uses a fresh 400 ms', () => {
  for (const elapsed of [20, 40]) {
    const h = harness()
    h.session.update()
    h.tick(elapsed)
    h.select(target(2, 'left'))
    h.session.update()
    const delay = elapsed === 40 ? 200 : 400
    h.tick(delay - 1)
    assert.equal(h.flips.length, 0)
    h.tick(1)
    assert.equal(h.flips[0].direction, 'left')
  }
})

test('new drag sessions cannot inherit shortened timing or fire an old alarm', () => {
  const h = harness()
  h.session.update()
  h.tick(40)
  const stale = [...h.timers.values()][0].callback
  h.select(target(0, 'right', 'drag2'))
  h.session.update()
  stale()
  h.tick(399)
  assert.equal(h.flips.length, 0)
  h.tick(1)
  assert.equal(h.flips[0].session, 'drag2')
})

test('alarm validates latest target, including disappearance without a pointer move', () => {
  for (const elapsed of [20, 100]) {
    const h = harness()
    h.session.update()
    h.tick(elapsed)
    h.select(null)
    h.tick(1000)
    assert.equal(h.flips.length, 0)
    assert.equal(h.session.state().phase, 'idle')
  }
})

test('animation locks paging until matching completion, then rearms with stationary pointer', () => {
  const h = harness()
  h.session.update()
  h.tick(400)
  h.session.startTransition(1)
  h.select(target(1))
  h.session.update()
  h.tick(1000)
  assert.equal(h.flips.length, 1)
  h.session.finishTransition(0)
  assert.equal(h.rechecks, 0)
  h.session.finishTransition(1)
  assert.equal(h.rechecks, 1)
  h.tick(400)
  assert.equal(h.flips.length, 2)
  assert.equal(h.flips[1].toPage, 2)
})

test('manual transition cancels pending edge alarms and drop prevents rearming', () => {
  const h = harness()
  h.session.update()
  h.tick(40)
  h.session.startTransition(2)
  h.tick(1000)
  assert.equal(h.flips.length, 0)
  h.select(null)
  h.session.clear()
  h.session.finishTransition(2)
  h.tick(1000)
  assert.equal(h.session.state().phase, 'idle')
  assert.equal(h.timers.size, 0)
})

test('dispose invalidates even already queued callbacks', () => {
  const h = harness()
  h.session.update()
  const callbacks = [...h.timers.values()].map(t => t.callback)
  h.session.dispose()
  callbacks.forEach(fn => fn())
  assert.equal(h.flips.length, 0)
  assert.equal(h.timers.size, 0)
})

test('page limits include RTL, preceding pages and at most one trailing empty page', () => {
  const resolve = (page, direction, order, rtl = false) =>
    getEdgePageTarget({ page, direction, order, rtl, pageSize: 2 })
  assert.equal(resolve(0, 'left', ['a', null]), null)
  assert.deepEqual(resolve(0, 'right', ['a', null]), { toPage: 1, createPage: true })
  assert.deepEqual(resolve(0, 'right', ['a', null, 'b', null]), { toPage: 1, createPage: false })
  assert.equal(resolve(1, 'right', ['a', null, null, null]), null)
  assert.deepEqual(resolve(1, 'left', ['a', null, null, null]), { toPage: 0, createPage: false })
  assert.equal(resolve(0, 'right', ['a', null], true), null)
  assert.deepEqual(resolve(0, 'left', ['a', null], true), { toPage: 1, createPage: true })
})

test('hit bands follow viewport origin and exclude dock/outside; returning touch cancels a large ghost', () => {
  const rect = { left: 100, right: 1100, top: 120, bottom: 700 }
  const hit = (x, y = 300, centerX = x, previous = null) =>
    resolveEdgeDirection({ rect, pointer: { x, y }, centerX, previous })
  assert.equal(hit(156), 'left')
  assert.equal(hit(157), null)
  assert.equal(hit(1044), 'right')
  assert.equal(hit(1043), null)
  assert.equal(hit(99), null)
  assert.equal(hit(1101), null)
  assert.equal(hit(1050, 701), null)
  assert.equal(hit(150, 119), null)
  assert.equal(hit(1000, 300, 1080), 'right')
  assert.equal(hit(1000, 300, 1080, 'right'), null)
})

test('edge previews use monotonic quartic easing, exact endpoints and no overshoot', () => {
  assert.equal(quarticOut(0.5), 0.9375)
  assert.equal(quarticOut(-1), 0)
  assert.equal(quarticOut(2), 1)
  const frames = pageOffsetFrames(-60, -1000)
  assert.equal(frames.length, 61)
  const x = frames.map(frame => Number.parseFloat(frame.left))
  assert.ok(frames.every(frame => Object.keys(frame).length === 2))
  assert.equal(x[0], -60)
  assert.equal(x.at(-1), -1000)
  x.slice(1).forEach((value, i) => assert.ok(value <= x[i] && value >= -1000))
  assert.equal(EDGE_PAGING.peekDuration, 360)
  assert.equal(EDGE_PAGING.pageDuration, 280)
})

test('v1.0.9 slides overshoot once, fading only the outgoing page in either direction', () => {
  assert.equal(resolvePageSlideDuration(), 280)
  assert.equal(pageSlideProgress(-1), 0)
  assert.equal(pageSlideProgress(2), 1)
  for (const distance of [1000, -1000]) {
    const options = { easing: pageSlideProgress }
    const outgoing = pageOffsetFrames(0, -distance, { ...options, opacity: { from: 1, to: 0 } })
    const incoming = pageOffsetFrames(distance, 0, options)
    const remaining = incoming.map(frame => Number.parseFloat(frame.left) / distance)
    assert.equal(remaining[0], 1)
    assert.ok(Math.abs(remaining[15] - 0.1775) < 0.001)
    assert.ok(Math.abs(remaining[30] - 0.0025) < 0.001)
    const peak = Math.min(...remaining)
    assert.ok(Math.abs(peak + 0.0112) < 0.0001)
    assert.equal(remaining.indexOf(peak), 40)
    assert.equal(incoming.at(-1).left, '0px')
    incoming.forEach((frame, i) => {
      const gap = Number.parseFloat(frame.left) - Number.parseFloat(outgoing[i].left)
      assert.ok(Math.abs(gap - distance) < 1e-9)
      assert.equal(frame.opacity, undefined)
      assert.ok(Math.abs(outgoing[i].opacity - Math.max(0, remaining[i])) < 1e-9)
      if (i > 0 && i <= 40) assert.ok(remaining[i] < remaining[i - 1])
      if (i > 40) assert.ok(remaining[i] > remaining[i - 1])
    })
  }
})

test('reduced motion immediately resolves at destination without requesting animation', async () => {
  const node = {
    style: {},
    animate() {
      assert.fail('must not animate')
    },
  }
  const motion = animatePageOffset(node, -60, 0, 0, {
    easing: pageSlideProgress,
    opacity: { from: 1, to: 0 },
  })
  await motion.finished
  assert.equal(node.style.left, '')
  assert.equal(node.style.opacity, '0')
})

test('an idle page clears stale offsets without starting a new animation', async () => {
  const node = {
    style: { left: '24px' },
    animate() {
      assert.fail('an idle page must not animate')
    },
  }
  await animatePageOffset(node, 0, 0, 360).finished
  assert.equal(node.style.left, '')
})

test('WAAPI cancellation freezes current position and resolves; completion writes final position', async () => {
  const original = globalThis.getComputedStyle
  globalThis.getComputedStyle = () => ({ left: '-25px' })
  try {
    let finish,
      cancellations = 0
    const node = {
      style: {},
      animate: () => ({
        finished: new Promise(r => {
          finish = r
        }),
        cancel() {
          cancellations++
        },
      }),
    }
    const first = animatePageOffset(node, 0, -60, 360)
    first.cancel()
    await first.finished
    assert.equal(node.style.left, '-25px')
    finish()
    await Promise.resolve()
    assert.equal(node.style.left, '-25px')
    const second = animatePageOffset(node, -25, -60, 360)
    finish()
    await second.finished
    assert.equal(node.style.left, '-60px')
    assert.equal(cancellations, 2)
  } finally {
    globalThis.getComputedStyle = original
  }
})

test('WebView without WAAPI runs the same curve via animation frames and cleans up', async context => {
  context.mock.method(performance, 'now', () => 1000)
  const original = globalThis.window
  const frames = new Map()
  let id = 0
  globalThis.window = {
    requestAnimationFrame(fn) {
      frames.set(++id, fn)
      return id
    },
    cancelAnimationFrame(key) {
      frames.delete(key)
    },
  }
  try {
    const node = { style: {} }
    const options = { easing: pageSlideProgress, opacity: { from: 1, to: 0 } }
    const motion = animatePageOffset(node, 0, -1000, 280, options)
    const advance = elapsed => {
      const [key, fn] = frames.entries().next().value
      frames.delete(key)
      fn(1000 + elapsed)
    }
    advance(140)
    assert.equal(node.style.left, pageOffsetFrames(0, -1000, options)[30].left)
    advance(210)
    assert.ok(Number.parseFloat(node.style.left) < -1000)
    assert.equal(node.style.opacity, '0')
    advance(280)
    await motion.finished
    assert.equal(node.style.left, '-1000px')
    assert.equal(frames.size, 0)
  } finally {
    globalThis.window = original
  }
})

test('the edge hint can still animate opacity alongside its position', async () => {
  const captured = []
  const node = () => ({
    style: {},
    animate(frames, options) {
      captured.push({ frames, options })
      return { finished: Promise.resolve(), cancel() {} }
    },
  })
  const content = node(),
    background = node()
  const options = { easing: pageSlideProgress }
  const a = animatePageOffset(content, 1000, 0, 280, { ...options, opacity: { from: 0, to: 1 } })
  const b = animatePageOffset(background, -90, -1000, 280, {
    ...options,
    opacity: { from: 0.2, to: 0 },
  })
  await Promise.all([a.finished, b.finished])
  captured[0].frames.forEach((frame, i) => {
    assert.ok(frame.opacity >= 0 && frame.opacity <= 1)
    assert.ok(Math.abs(captured[1].frames[i].opacity - 0.2 * (1 - frame.opacity)) < 1e-12)
  })
  assert.equal(content.style.opacity, '1')
  assert.equal(content.style.left, '')
  assert.equal(background.style.opacity, '0')
  assert.equal(captured[0].options.duration, captured[1].options.duration)
})
