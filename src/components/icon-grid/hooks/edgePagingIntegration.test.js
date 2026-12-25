import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as policy from '../domain/edgePagingPolicy.ts'
import * as session from '../domain/edgePagingSession.ts'
import * as motionTokens from '../domain/motionTokens.ts'
import * as pagedWheel from '../domain/pagedWheelInput.ts'
import * as slots from '../domain/slots.ts'
import * as wheelPolicy from '../domain/wheelPagePolicy.ts'
import * as model from '../model.ts'

function hookRunner() {
  const values = [],
    effects = []
  let cursor = 0,
    dirty = false
  const react = {
    useRef(value) {
      const i = cursor++
      values[i] ??= { current: value }
      return values[i]
    },
    useState(value) {
      const i = cursor++
      if (!(i in values)) values[i] = typeof value === 'function' ? value() : value
      return [
        values[i],
        next => {
          if (!Object.is(values[i], next)) {
            values[i] = next
            dirty = true
          }
        },
      ]
    },
    useCallback(fn, deps) {
      const i = cursor++
      const old = values[i]
      if (!old || deps.some((v, j) => !Object.is(v, old.deps[j]))) values[i] = { fn, deps }
      return values[i].fn
    },
    useLayoutEffect(fn, deps) {
      const i = cursor++
      const old = values[i]
      if (!old || !deps || deps.some((v, j) => !Object.is(v, old.deps[j]))) {
        effects.push(() => {
          old?.cleanup?.()
          values[i] = { deps, cleanup: fn() }
        })
      }
    },
  }
  return {
    react,
    render(fn, attach = () => {}) {
      let result
      for (let count = 0; count < 15; count++) {
        cursor = 0
        dirty = false
        result = fn()
        attach(result)
        effects.splice(0).forEach(effect => effect())
        if (!dirty) return result
      }
      assert.fail('unstable render loop')
    },
    unmount() {
      values.forEach(v => v?.cleanup?.())
    },
  }
}
function load(file, modules, globals = {}) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  const exports = {}
  runInNewContext(compiled, {
    exports,
    require: name => {
      assert.ok(name in modules, 'unexpected module: ' + name)
      return modules[name]
    },
    ...globals,
  })
  return exports
}

test('edge hook uses latest page/drag refs, extends one empty page, and blocks folder-open paging', () => {
  const hooks = hookRunner(),
    timers = new Map()
  let id = 0,
    prepared = 0,
    rechecked = 0
  const rect = { left: 0, right: 1000, top: 0, bottom: 800 }
  const viewport = { getBoundingClientRect: () => rect }
  const drag = {
    pointerId: 1,
    dragStartedAt: 1,
    draggingId: 'folder',
    context: 'outer',
    draggingItem: { kind: 'folder', id: 'folder', size: '2x2', children: [] },
    pointerX: 990,
    pointerY: 300,
    offsetX: 80,
    workingOrder: ['a', null],
  }
  const params = {
    disabled: false,
    itemWidth: 60,
    gridGap: 8,
    containerRef: {
      current: {
        closest: () => viewport,
        getBoundingClientRect: () => ({ top: 100, bottom: 700 }),
      },
    },
    dragRef: { current: drag },
    currentPageRef: { current: 0 },
    pageSizeRef: { current: 2 },
    setCurrentPage: page => {
      params.currentPageRef.current = page
    },
    setDragState: state => {
      params.dragRef.current = state
    },
    prepare: () => {
      prepared++
    },
    recheck: d => {
      assert.equal(d, params.dragRef.current)
      rechecked++
    },
  }
  const { useEdgeAutoPaging } = load(
    './useEdgeAutoPaging.ts',
    {
      react: hooks.react,
      '../model': model,
      '../domain/slots': slots,
      '../domain/edgePagingPolicy': policy,
      '../domain/edgePagingSession': session,
    },
    {
      window: {
        setTimeout: (fn, ms) => {
          timers.set(++id, { fn, ms })
          return id
        },
        clearTimeout: key => timers.delete(key),
      },
      getComputedStyle: () => ({ direction: 'ltr' }),
    }
  )
  const render = () => hooks.render(() => useEdgeAutoPaging(params))
  let control = render()
  assert.equal(control.maybeHandleOuterEdgeSwitch(drag, 990, 300), true)
  control = render()
  assert.equal(control.edgePaging.state.phase, 'pending')
  const main = [...timers].find(([, t]) => t.ms === 400)
  timers.delete(main[0])
  main[1].fn()
  control = render()
  assert.equal(params.currentPageRef.current, 1)
  assert.equal(params.dragRef.current.workingOrder.length, 4)
  control.edgePaging.onTransitionStart(1)
  control.edgePaging.onTransitionEnd(1)
  assert.equal(rechecked, 1)
  assert.ok(prepared >= 2)
  assert.equal(control.maybeHandleOuterEdgeSwitch(params.dragRef.current, 990, 300), false)
  params.disabled = true
  control = render()
  assert.equal(control.maybeHandleOuterEdgeSwitch(params.dragRef.current, 10, 300), false)
  params.disabled = false
  control = render()
  assert.equal(control.maybeHandleOuterEdgeSwitch(params.dragRef.current, 10, 300), true)
  hooks.unmount()
  assert.equal(timers.size, 0)
})

function pageMotionHarness(wheel) {
  const hooks = hookRunner(),
    motions = [],
    completed = [],
    starts = [],
    frames = []
  const node = () => ({
    style: {},
    x: 0,
    offsetWidth: 1400,
    getBoundingClientRect: () => ({ width: 1400 }),
    closest: () => ({ getBoundingClientRect: () => ({ width: 1000 }) }),
  })
  const nodes = {
    oldPageLayerRef: node(),
    currentPageLayerRef: node(),
    peekLayerRef: node(),
  }
  let reducedMotion = false
  const edge = {
    state: { phase: 'peeking', target: { direction: 'right' } },
    onTransitionStart: page => starts.push(page),
    onTransitionEnd: page => completed.push(page),
  }
  const { useOuterPageMotion } = load(
    './useOuterPageMotion.ts',
    {
      react: hooks.react,
      'framer-motion': { useReducedMotion: () => reducedMotion },
      '../domain/motionTokens': motionTokens,
      '../domain/edgePagingPolicy': policy,
      '../views/pageTranslationMotion': {
        readPageOffset: n => n.x,
        animatePageOffset(n, from, to, duration, { easing, opacity } = {}) {
          let resolve
          const motion = {
            n,
            from,
            to,
            duration,
            easing,
            opacity,
            finished: new Promise(r => {
              resolve = r
            }),
            cancel() {
              resolve()
            },
            finish() {
              n.x = to
              resolve()
            },
          }
          motions.push(motion)
          return motion
        },
      },
    },
    {
      getComputedStyle: () => ({ direction: 'ltr' }),
      window: {
        requestAnimationFrame: fn => {
          frames.push(fn)
          return frames.length
        },
        cancelAnimationFrame: () => {},
      },
    }
  )
  const render = (data, reduced = false) => {
    reducedMotion = reduced
    return hooks.render(
      () => useOuterPageMotion(data, 872, edge, undefined, wheel),
      result => {
        Object.entries(nodes).forEach(([key, n]) => {
          result[key].current = n
        })
      }
    )
  }
  return { render, nodes, motions, edge, completed, starts, frames, unmount: hooks.unmount }
}

test('page animation continues from peek, locks duration across drop, and acknowledges completion', async () => {
  let wheelTransitionPage = null
  let transitionStarts = 0
  let transitionFinishes = 0
  let transitionCancels = 0
  const harness = pageMotionHarness({
    startPageTransition(page) {
      transitionStarts++
      const fromWheel = page === wheelTransitionPage
      wheelTransitionPage = null
      return fromWheel ? 'normal' : null
    },
    completePageTransition: () => transitionFinishes++,
    cancelPageTransition: () => transitionCancels++,
  })
  const { render, nodes, motions, edge, completed, starts, frames } = harness
  render({ page: 0, dragContext: 'outer' })
  nodes.peekLayerRef.x = -60
  edge.state = { phase: 'paging', target: { direction: 'right' } }
  render({ page: 1, dragContext: 'outer' })
  // Both incoming/outgoing pages must remain visible beyond the padded grid bounds.
  for (const node of Object.values(nodes)) assert.notEqual(node.style.overflow, 'hidden')
  const pageMotions = motions.slice(-3)
  assert.equal(pageMotions[0].to, -1400)
  assert.deepEqual({ ...pageMotions[0].opacity }, { from: 1, to: 0 })
  assert.equal(pageMotions[1].from, 1400)
  assert.equal(pageMotions[1].opacity, undefined, 'page opacity would isolate live folder blur')
  assert.equal(pageMotions[2].from, -60)
  pageMotions.forEach(motion => {
    assert.equal(motion.duration, 280)
    assert.equal(motion.easing, motionTokens.pageSlideProgress)
  })
  assert.deepEqual(starts, [1])
  const count = motions.length
  render({ page: 1, dragContext: null })
  assert.equal(motions.length, count, 'drop must not restart animation')
  pageMotions.forEach(m => m.finish())
  await new Promise(resolve => setImmediate(resolve))
  frames.splice(0).forEach(fn => fn())
  render({ page: 1, dragContext: null })
  assert.deepEqual(completed, [1])
  for (const node of Object.values(nodes)) assert.notEqual(node.style.overflow, 'hidden')
  assert.equal(nodes.peekLayerRef.x, 0)

  wheelTransitionPage = 2
  render({ page: 2, dragContext: null })
  const wheelMotions = motions.slice(-3)
  wheelMotions.forEach(motion => {
    assert.equal(motion.duration, 240)
    assert.equal(motion.easing, motionTokens.pageSlideProgress)
  })
  wheelMotions[0].finish()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(frames.length, 0, 'the wheel lock lasts through all page-layer motions')
  assert.equal(transitionFinishes, 1)
  wheelMotions.forEach(motion => motion.finish())
  await new Promise(resolve => setImmediate(resolve))
  frames.splice(0).forEach(fn => fn())
  render({ page: 2, dragContext: null })
  assert.equal(transitionFinishes, 2)

  render({ page: 1, dragContext: null })
  const interrupted = motions.slice(-3)
  assert.equal(interrupted[1].from, -1400)
  render({ page: 2, dragContext: null })
  const replacement = motions.slice(-3)
  assert.equal(replacement[1].from, 1400)
  await Promise.all(interrupted.map(motion => motion.finished))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(frames.length, 0, 'interrupted slide cannot schedule completion')
  replacement.forEach(motion => motion.finish())
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(frames.length, 1)

  wheelTransitionPage = 3
  render({ page: 3, dragContext: null }, true)
  frames.splice(0).forEach(fn => fn())
  assert.equal(transitionFinishes, 2, 'a superseded completion frame must not release the lock')
  assert.deepEqual(completed, [1, 2])
  assert.equal(transitionStarts, 5)
  motions.slice(-3).forEach(motion => assert.equal(motion.duration, 0))
  harness.unmount()
  await new Promise(resolve => setImmediate(resolve))
  frames.splice(0).forEach(fn => fn())
  assert.equal(transitionFinishes, 2, 'cancelled motions cannot report completion')
  assert.equal(transitionCancels, 1)
})

function wheelHarness(overrides = {}) {
  const hooks = hookRunner()
  const events = []
  const pageRef = { current: 0 }
  const viewport = { clientHeight: 600, clientWidth: 800, closest: () => null }
  let timeStamp = 0
  const { useWheelPageStep } = load(
    './useWheelPageStep.ts',
    {
      react: hooks.react,
      '../domain/pagedWheelInput': pagedWheel,
      '../domain/wheelPagePolicy': wheelPolicy,
    },
    {
      window: {
        getComputedStyle: element => ({
          overflowY: element.overflowY ?? 'hidden',
          overflowX: element.overflowX ?? 'hidden',
        }),
      },
    }
  )
  const params = {
    enabled: true,
    pageCount: 5,
    currentPageRef: pageRef,
    setCurrentPage: page => events.push(['page', page]),
    clearEdgeSwitchTimer: () => events.push(['cancel']),
    clearOuterDragInteractionForPageSwitch: () => events.push(['prepare']),
    ...overrides,
  }
  let wheel = hooks.render(() => useWheelPageStep(params))
  const dispatch = (listener, deltaY, deltaMode = 0, interval = 12, eventOverrides = {}) => {
    timeStamp += interval
    let prevented = false
    listener({
      deltaY,
      deltaX: eventOverrides.deltaX ?? 0,
      deltaMode,
      timeStamp,
      target: eventOverrides.target ?? viewport,
      currentTarget: viewport,
      ctrlKey: eventOverrides.ctrlKey ?? false,
      defaultPrevented: eventOverrides.defaultPrevented ?? false,
      preventDefault: () => {
        prevented = true
      },
    })
    return prevented
  }
  return {
    events,
    pageRef,
    motion: wheel.motion,
    listener: () => wheel.onWheel,
    dispatch,
    render: changes => {
      wheel = hooks.render(() => useWheelPageStep({ ...params, ...changes }))
      return wheel
    },
    unmount: hooks.unmount,
    input(deltaY, deltaMode = 0, interval = 12, overrides = {}) {
      return dispatch(wheel.onWheel, deltaY, deltaMode, interval, overrides)
    },
  }
}

test('a mounted wheel listener reads current page count and interaction guards after rerender', () => {
  const pageCountHarness = wheelHarness({ pageCount: 1 })
  const pageCountListener = pageCountHarness.listener()
  pageCountHarness.render({ pageCount: 2 })
  pageCountHarness.dispatch(pageCountListener, 90)
  assert.deepEqual(pageCountHarness.events, [['cancel'], ['page', 1]])
  pageCountHarness.unmount()

  const enabledHarness = wheelHarness({ enabled: false })
  const enabledListener = enabledHarness.listener()
  enabledHarness.render({ enabled: true })
  enabledHarness.dispatch(enabledListener, 90)
  assert.deepEqual(enabledHarness.events, [['cancel'], ['page', 1]])
  enabledHarness.unmount()

  const folderHarness = wheelHarness({ folderOpen: true })
  const folderListener = folderHarness.listener()
  folderHarness.render({ folderOpen: false })
  folderHarness.dispatch(folderListener, 90)
  assert.deepEqual(folderHarness.events, [['cancel'], ['page', 1]])
  folderHarness.unmount()
})

test('wheel paging commits promptly and merges one pending step until the page transition finishes', () => {
  const { events, pageRef, motion, input, unmount } = wheelHarness({ dragContext: 'outer' })
  input(35)
  assert.equal(events.length, 0)
  input(35)
  assert.deepEqual(events, [['cancel'], ['prepare'], ['page', 1]])
  assert.equal(motion.startPageTransition(1), 'normal')

  input(3, 1, 150)
  input(-35)
  assert.equal(events.length, 3, 'rapid wheel input must wait for the active transition')
  input(-35)
  assert.equal(events.length, 3, 'direction changes must wait for the active transition')

  motion.completePageTransition()
  assert.deepEqual(events.slice(3), [['cancel'], ['prepare'], ['page', 0]])
  assert.equal(motion.startPageTransition(0), 'normal')
  const eventsAtBoundary = events.length
  input(-3, 1)
  input(-3, 1)
  motion.completePageTransition()
  assert.equal(pageRef.current, 0, 'input at the first page must not create another page')
  assert.equal(events.length, eventsAtBoundary, 'boundary input must not cancel or commit paging')
  unmount()
})

test('a slow slide coalesces multiple wheel steps and a fresh gesture resumes normal speed', () => {
  const { pageRef, motion, input, unmount } = wheelHarness()
  input(90)
  assert.equal(motion.startPageTransition(1), 'normal')
  for (let index = 0; index < 8; index++) input(90, 0, 150)
  assert.equal(pageRef.current, 1)
  motion.completePageTransition()
  assert.equal(pageRef.current, 2)
  assert.equal(motion.startPageTransition(2), 'fast')
  motion.completePageTransition()
  assert.equal(pageRef.current, 2)
  input(90, 0, 300)
  assert.equal(motion.startPageTransition(3), 'normal')
  input(90, 0, 150)
  input(0, 0, 12, { deltaX: -35 })
  motion.completePageTransition()
  assert.equal(pageRef.current, 3, 'a partial reversal cancels a queued tick')
  unmount()
})

test('a final outward wheel step at either boundary clears a queued reversal', () => {
  for (const direction of [-1, 1]) {
    const { events, pageRef, motion, input, unmount } = wheelHarness({ pageCount: 3 })
    pageRef.current = 1
    input(direction * 90)
    assert.equal(motion.startPageTransition(1 + direction), 'normal')
    input(-direction * 90)
    input(direction * 90)
    motion.completePageTransition()
    assert.deepEqual(events, [['cancel'], ['page', 1 + direction]])
    unmount()
  }
})

for (const [interval, pages, reduced] of [
  [80, 4, false],
  [150, 7, false],
  [250, 8, false],
  [150, 8, true],
]) {
  test(`eight wheel ticks ${interval}ms apart finish ${pages} slides, reduced ${reduced}`, async () => {
    const wheel = wheelHarness({ pageCount: 20 })
    const view = pageMotionHarness(wheel.motion)
    view.edge.state = { phase: 'idle' }
    view.render({ page: 0 }, reduced)
    let finishAt = Infinity
    function render(now) {
      const { pageTransition } = view.render({ page: wheel.pageRef.current }, reduced)
      if (!pageTransition) return
      const duration = view.motions.at(-2).duration
      assert.equal(duration, reduced ? 0 : view.starts.length === 1 ? 240 : 170)
      for (const layer of view.motions.slice(-3)) assert.equal(layer.duration, duration)
      finishAt = now + duration + 16 // Include the completion frame after all layers settle.
    }
    async function advanceTo(time) {
      while (finishAt <= time) {
        const now = finishAt
        finishAt = Infinity
        view.motions.slice(-3).forEach(layer => layer.finish())
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(view.frames.length, 1)
        view.frames.shift()()
        render(now)
      }
    }
    for (let i = 0; i < 8; i++) {
      await advanceTo(i * interval)
      const page = wheel.pageRef.current
      wheel.input(100, 0, i ? interval : 0)
      if (finishAt === Infinity) render(i * interval)
      else assert.equal(wheel.pageRef.current, page, 'never interrupt an active slide')
    }
    await advanceTo(8 * interval + 1000)
    assert.deepEqual(
      view.completed,
      Array.from({ length: pages }, (_, i) => i + 1)
    )
    assert.deepEqual(view.starts, view.completed)
    view.unmount()
    wheel.unmount()
  })
}

test('wheel paging discards queued input on reset, view lock, or a new non-wheel transition', () => {
  const { events, motion, input, render, unmount } = wheelHarness({ layoutResetToken: 0 })
  input(90)
  assert.equal(motion.startPageTransition(1), 'normal')
  input(90, 0, 150)
  render({ layoutResetToken: 1 })
  motion.completePageTransition()
  assert.deepEqual(events, [['cancel'], ['page', 1]])

  input(90)
  assert.equal(motion.startPageTransition(2), 'normal')
  input(90, 0, 150)
  render({ enabled: false })
  input(90)
  motion.cancelPageTransition()
  motion.completePageTransition()
  assert.deepEqual(events.slice(2), [['cancel'], ['page', 2]])

  const resumed = render({ enabled: true })
  input(90)
  assert.equal(motion.startPageTransition(3), 'normal')
  input(90, 0, 150)
  assert.equal(motion.startPageTransition(1), null)
  motion.completePageTransition()
  assert.deepEqual(events.slice(4), [['cancel'], ['page', 3]])
  assert.equal(resumed.motion.completePageTransition, motion.completePageTransition)
  unmount()
})

test('wheel paging yields to browser zoom, prevented events, protected controls, and nested scrolling', () => {
  const { events, input, unmount } = wheelHarness()
  const page = { parentElement: null }
  const dock = { closest: selector => (selector.includes('[data-dock]') ? dock : null) }
  const pagination = { closest: selector => selector.includes('[data-pagination]') }
  const folderScroller = {
    closest: selector => (selector.includes('[data-folder-scrollable]') ? folderScroller : null),
  }
  const nested = {
    parentElement: page,
    overflowY: 'auto',
    scrollTop: 10,
    scrollHeight: 100,
    clientHeight: 50,
    scrollLeft: 0,
    scrollWidth: 50,
    clientWidth: 50,
    closest: () => null,
  }
  assert.equal(input(90, 0, 12, { ctrlKey: true }), false)
  assert.equal(input(90, 0, 12, { defaultPrevented: true }), false)
  assert.equal(input(90, 0, 12, { target: dock }), false)
  assert.equal(input(90, 0, 12, { target: pagination }), false)
  assert.equal(input(90, 0, 12, { target: folderScroller }), false)
  assert.equal(input(90, 0, 12, { target: nested }), false)
  assert.deepEqual(events, [])
  unmount()
})

test('wheel page input converts line and page modes and preserves horizontal gesture direction', () => {
  const policy = load('../domain/wheelPagePolicy.ts', {
    '../constants': { WHEEL_PAGE_DELTA_THRESHOLD: 54 },
  })
  const viewport = { clientHeight: 600, clientWidth: 1000 }
  assert.equal(policy.getPrimaryWheelDelta({ deltaX: 0, deltaY: 1, deltaMode: 1 }, viewport), 40)
  assert.equal(policy.getPrimaryWheelDelta({ deltaX: 0, deltaY: 1, deltaMode: 2 }, viewport), 600)
  assert.equal(
    policy.getPrimaryWheelDelta({ deltaX: -70, deltaY: 20, deltaMode: 0 }, viewport),
    -70
  )
  assert.equal(policy.normalizeWheelPageDelta(Number.NaN, 0, 600), 0)
})

test('wheel sequence recognizes a pause independently of slide duration and direction reversal', () => {
  const first = wheelPolicy.accumulateWheelPageInput(null, 54, 0)
  const continuous = wheelPolicy.accumulateWheelPageInput(first, 90, 259)
  const independent = wheelPolicy.accumulateWheelPageInput(continuous, 54, 519)
  const reversed = wheelPolicy.accumulateWheelPageInput(independent, -54, 520)

  assert.equal(first.shouldStep, true)
  assert.equal(continuous.shouldStep, false, 'the active sequence commits only once')
  assert.equal(independent.shouldStep, true, 'a 260ms pause starts a new sequence')
  assert.equal(reversed.shouldStep, true, 'a direction reversal starts a new sequence')
})

test('wheel paging yields to a nested scrollable area only while it can consume the gesture', () => {
  const getStyle = () => ({ overflowY: 'auto', overflowX: 'hidden' })
  const canConsume = (target, root, x, y) =>
    wheelPolicy.canNestedScrollConsumeWheel(target, root, x, y, getStyle)
  const root = { parentElement: null }
  const child = {
    parentElement: root,
    scrollTop: 60,
    scrollHeight: 220,
    clientHeight: 120,
    scrollLeft: 0,
    scrollWidth: 100,
    clientWidth: 100,
  }
  assert.equal(canConsume(child, root, 0, 40), true)
  assert.equal(canConsume(child, root, 0, -40), true)
  child.scrollTop = 0
  assert.equal(canConsume(child, root, 0, -40), false)
  child.scrollTop = 60
  assert.equal(canConsume(child, root, 0, 80), true)
  assert.equal(canConsume(root, root, 0, 40), false)
})

function scrollGroupHarness(heights, initialPage = 0) {
  const hooks = hookRunner()
  const changes = []
  const listeners = new Set()
  class Element {
    constructor(parentElement = null, selector = '') {
      this.parentElement = parentElement
      this.selector = selector
    }
    closest(selectors) {
      return selectors.split(',').includes(this.selector)
        ? this
        : this.parentElement?.closest(selectors)
    }
  }
  const viewport = Object.assign(new Element(), {
    clientHeight: 600,
    scrollTop: 0,
    ownerDocument: { querySelector: selectors => selectors.split(',').includes(viewport.blocker) },
    addEventListener(type, listener, options) {
      assert.equal(type, 'wheel')
      assert.equal(options.passive, false)
      listeners.add(listener)
    },
    removeEventListener: (_, listener) => listeners.delete(listener),
  })
  const { useScrollGroupWheel } = load(
    '../scroll/useScrollGroupWheel.ts',
    {
      react: { ...hooks.react, useEffectEvent: fn => fn },
      '../domain/wheelPagePolicy': wheelPolicy,
    },
    { Element, window: { getComputedStyle: element => element } }
  )
  const params = {
    currentPage: initialPage,
    containerRef: { current: viewport },
    groupCount: heights.length,
    disabled: false,
    onActivePageChange: page => changes.push(page),
  }
  function render(update) {
    Object.assign(params, update)
    viewport.scrollHeight = heights[params.currentPage]
    hooks.render(() => useScrollGroupWheel(params))
  }
  render()
  let timeStamp = 0
  function wheel(deltaY, interval = 12, overrides = {}) {
    timeStamp += interval
    const count = changes.length
    let prevented = false
    for (const listener of [...listeners]) {
      listener({
        deltaY,
        deltaX: 0,
        deltaMode: 0,
        timeStamp,
        target: viewport,
        preventDefault: () => {
          prevented = true
        },
        ...overrides,
      })
    }
    if (changes.length !== count) render({ currentPage: changes.at(-1) })
    return prevented
  }
  return { changes, wheel, render, viewport, Element, unmount: hooks.unmount }
}

test('short and empty grids switch once per gesture on icons or blank space without a slide', () => {
  const { changes, wheel, viewport, Element, unmount } = scrollGroupHarness([600, 600, 600, 600])
  assert.equal(wheel(-120), false, 'no wrap from the first group')
  assert.equal(wheel(2), false)
  const icon = new Element(viewport, '[data-icon]')
  assert.equal(wheel(30, 300, { target: icon }), false)
  assert.equal(wheel(26, 12, { target: icon }), false, 'a light scroll should not change groups')
  assert.equal(wheel(24, 12, { target: icon }), true)
  for (const delta of [95, 80, -1, 72, 50, 22, 10, 3]) assert.equal(wheel(delta, 50), false)
  assert.deepEqual(changes, [1])
  assert.equal(wheel(3, 300, { deltaMode: 1 }), true)
  assert.equal(wheel(1, 300, { deltaMode: 2 }), true)
  assert.equal(wheel(120, 300), false, 'no wrap at the last group')
  assert.equal(wheel(-120), true)
  assert.equal(wheel(-120, 300), true)
  assert.deepEqual(changes, [1, 2, 3, 2, 1])
  unmount()
  assert.equal(wheel(120), false)
})

test('long groups keep native scrolling and enter adjacent lists at the matching edge', () => {
  const { changes, wheel, viewport } = scrollGroupHarness([1000, 1200, 800], 1)
  viewport.scrollTop = 400
  assert.equal(wheel(120), false)
  viewport.scrollTop = 599.75 // Native scrolling reaches the rounded lower edge.
  assert.equal(wheel(90), false, 'momentum reaching the edge must not change groups')
  assert.equal(wheel(120, 300), true)
  assert.equal(viewport.scrollTop, 0)
  assert.equal(wheel(-120), true)
  assert.equal(viewport.scrollTop, 600, 'measure the previous group after rendering it')
  assert.equal(wheel(-120, 300), false)
  viewport.scrollTop = 0.25
  assert.equal(wheel(-80), false)
  assert.equal(wheel(-80, 300), true)
  assert.equal(viewport.scrollTop, 400)
  assert.deepEqual(changes, [2, 1, 0])
})

test('sidebar group wheel leaves nested lists, overlays, zoom and dragging alone', () => {
  const { changes, wheel, render, viewport, Element } = scrollGroupHarness([600, 600, 600])
  const list = Object.assign(new Element(viewport), {
    overflowY: 'auto',
    scrollHeight: 300,
    clientHeight: 100,
  })
  for (const scrollTop of [0, 100, 200]) {
    list.scrollTop = scrollTop
    assert.equal(wheel(120, 300, { target: new Element(list) }), false)
  }
  for (const selector of [
    '[data-dock]',
    '[data-grid-mode-nav]',
    '[data-folder-scrollable]',
    '[data-icon-dragging="true"]',
  ]) {
    assert.equal(wheel(120, 300, { target: new Element(viewport, selector) }), false)
  }
  for (const event of [
    { ctrlKey: true },
    { defaultPrevented: true },
    { buttons: 1 },
    { deltaX: -150 },
  ]) {
    assert.equal(wheel(120, 300, event), false)
  }
  for (const blocker of [
    '[role="menu"]',
    '[aria-modal="true"]',
    '[data-scroll-group-id] [aria-pressed="true"]',
  ]) {
    viewport.blocker = blocker
    assert.equal(wheel(120, 300), false)
  }
  viewport.blocker = null
  render({ groupCount: 1 })
  assert.equal(wheel(120, 300), false)
  render({ groupCount: 3, disabled: true })
  assert.equal(wheel(120, 300), false)
  render({ disabled: false })
  assert.equal(wheel(40), false)
  render({ currentPage: 1 }) // A sidebar click starts a fresh sequence.
  assert.equal(wheel(40), false)
  assert.equal(wheel(40), true)
  assert.deepEqual(changes, [2])
})

test('edge hovering suppresses reorder but preserves an explicit anchor for drop from dock/folder', async () => {
  const { usePagedDragMoveProcessor } = await import('./usePagedDragMoveProcessor.ts')
  const { useScrollableDragMoveProcessor } =
    await import('../scroll/useScrollableDragMoveProcessor.ts')
  for (const createProcessor of [usePagedDragMoveProcessor, useScrollableDragMoveProcessor]) {
    let result,
      cleared = 0
    const state = {
      context: 'outer',
      pointerId: 1,
      draggingIds: ['a'],
      hoverTargetId: 'neighbor',
      folderPreviewTargetId: 'neighbor',
    }
    const process = createProcessor({
      dragRef: { current: state },
      isCompactOuterDrop: false,
      resolveTopLevelContextAtPoint: () => 'outer',
      maybeHandleOuterEdgeSwitch: () => true,
      clearOuterDwellTimer: () => {
        cleared++
      },
      resolveCandidateAnchorIndexByContext: () => 17,
      publishMoveDragState: value => {
        result = value
      },
      findTopLevelMaxOverlapHit: () => assert.fail('must not reorder at page edge'),
    })
    process(1, 990, 200)
    assert.equal(result.previewSlotIndex, 17)
    assert.equal(result.hoverTargetId, null)
    assert.equal(result.folderPreviewTargetId, null)
    assert.equal(cleared, 1)
  }
})

for (const [direction, toPage, swipeOffset] of [
  ['ltr', 2, -235],
  ['ltr', 0, 180],
  ['rtl', 2, 235],
  ['rtl', 0, -180],
  ['ltr', 2, -1330],
  ['ltr', 2, -1400],
  ['ltr', 2, null],
  ['ltr', 0, null],
  ['rtl', 2, null],
  ['rtl', 0, null],
]) {
  for (const reduced of [false, true]) {
    const gesture = swipeOffset === null ? 'button/wheel' : 'mouse swipe'
    test(`${gesture} mounts the new page at the correct start: ${direction}, page ${toPage}, reduced ${reduced}`, async () => {
      const hooks = hookRunner(),
        motions = [],
        frames = [],
        commits = []
      let data = { page: 1, dragContext: null },
        busy = false
      const offset = swipeOffset ?? 0
      let handoff = swipeOffset === null ? null : { page: 1, toPage, offset, width: 1400 }
      const node = () => ({
        style: {},
        x: 0,
        offsetWidth: 1400,
        getBoundingClientRect: () => ({ width: 1358 }),
      })
      const nodes = { oldPageLayerRef: node(), currentPageLayerRef: node(), peekLayerRef: node() }
      const swipe = {
        takeHandoff(from, to) {
          const value = handoff
          handoff = null
          return value?.page === from && value.toPage === to ? value : null
        },
        setPageTransitioning: value => {
          busy = value
        },
      }
      const { useOuterPageMotion } = load(
        './useOuterPageMotion.ts',
        {
          react: hooks.react,
          'framer-motion': { useReducedMotion: () => reduced },
          '../domain/motionTokens': motionTokens,
          '../domain/edgePagingPolicy': policy,
          '../views/pageTranslationMotion': {
            readPageOffset: n => n.x,
            animatePageOffset(n, from, to, duration, { easing, opacity } = {}) {
              let resolve
              const motion = {
                n,
                from,
                to,
                duration,
                easing,
                opacity,
                finished: new Promise(r => {
                  resolve = r
                }),
                cancel: () => resolve(),
                finish: () => {
                  n.x = to
                  resolve()
                },
              }
              motions.push(motion)
              return motion
            },
          },
        },
        {
          getComputedStyle: () => ({ direction }),
          window: {
            requestAnimationFrame: fn => {
              frames.push(fn)
              return frames.length
            },
            cancelAnimationFrame: () => {},
          },
        }
      )
      const render = () =>
        hooks.render(
          () => useOuterPageMotion(data, 872, undefined, swipe),
          result => {
            commits.push({ ready: result.pageReady, left: result.incomingStart })
            Object.entries(nodes).forEach(([key, value]) => {
              result[key].current =
                key === 'currentPageLayerRef' && !result.pageReady ? null : value
            })
          }
        )
      render()
      data = { page: toPage, dragContext: null }
      commits.length = 0
      render()
      const [outgoing, incoming, peek] = motions.slice(-3)
      const distance = (toPage > 1 ? 1 : -1) * (direction === 'rtl' ? -1 : 1) * 1400
      assert.deepEqual(commits, [
        { ready: false, left: 0 },
        { ready: true, left: reduced ? 0 : distance + offset },
      ])
      assert.equal(outgoing.from, offset, 'outgoing page preserves its last offset')
      assert.equal(
        incoming.from,
        distance + offset,
        'incoming page starts outside the viewport or where the swipe left it'
      )
      assert.equal(outgoing.to, -distance)
      assert.deepEqual({ ...outgoing.opacity }, { from: 1, to: 0 })
      assert.equal(incoming.opacity, undefined)
      assert.equal(peek.opacity, undefined)
      assert.equal(incoming.to, 0)
      assert.equal(incoming.from - outgoing.from, distance, 'pages remain one full viewport apart')
      assert.equal(peek.from, 0)
      assert.equal(busy, true)
      assert.equal(handoff, null)
      const duration =
        reduced || Math.abs(offset) === 1400
          ? 0
          : Math.max(120, 280 * (1 - Math.abs(offset) / 1400))
      for (const motion of [outgoing, incoming, peek]) {
        assert.equal(motion.duration, duration)
        assert.equal(motion.easing, motionTokens.pageSlideProgress)
      }
      const count = motions.length
      render()
      assert.equal(motions.length, count, 'unrelated render cannot restart the snap')
      ;[outgoing, incoming, peek].forEach(motion => motion.finish())
      await new Promise(resolve => setImmediate(resolve))
      frames.splice(0).forEach(fn => fn())
      render()
      assert.equal(busy, false)
      assert.deepEqual(commits.at(-1), { ready: true, left: 0 })
      hooks.unmount()
    })
  }
}
