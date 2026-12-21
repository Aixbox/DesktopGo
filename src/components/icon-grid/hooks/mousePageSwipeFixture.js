import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as constants from '../constants.ts'
import * as pointerCapture from './dragPointerCapture.ts'
import * as dragFocus from './dragFocus.ts'
import { createDragOutFixture } from './dragOutFixture.js'
import * as activation from './dragActivationPolicy.ts'
import * as swipePolicy from '../domain/pageSwipePolicy.ts'
import * as directDragOut from '../domain/directIconDragOut.ts'
import { writePageOffset } from '../views/pageTranslationMotion.ts'

function load(path, modules, globals) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  runInNewContext(code, {
    exports,
    require: name => {
      assert.ok(name in modules, `Unexpected import: ${name}`)
      return modules[name]
    },
    ...globals,
  })
  return exports
}

function hookRunner() {
  const cells = [],
    effects = []
  let cursor = 0
  return {
    react: {
      useRef: value => (cells[cursor++] ??= { current: value }),
      useState: value => {
        const cell = (cells[cursor++] ??= { value })
        return [
          cell.value,
          next => {
            cell.value = typeof next === 'function' ? next(cell.value) : next
          },
        ]
      },
      useEffect: (effect, deps) => {
        const i = cursor++
        if (cells[i] && deps?.every((d, j) => Object.is(d, cells[i].deps[j]))) return
        effects.push(() => {
          cells[i]?.cleanup?.()
          cells[i] = { deps, cleanup: effect() }
        })
      },
      useCallback: fn => fn,
      useEffectEvent: fn => {
        const cell = (cells[cursor++] ??= { fn, stable: (...args) => cell.fn(...args) })
        cell.fn = fn
        return cell.stable
      },
    },
    render(fn) {
      cursor = 0
      const value = fn()
      effects.splice(0).forEach(fn => fn())
      return value
    },
    dispose: () => cells.forEach(cell => cell?.cleanup?.()),
  }
}

function eventTarget() {
  const listeners = []
  return {
    listeners,
    addEventListener(type, callback, options) {
      listeners.push({ type, callback, capture: options === true || !!options?.capture })
    },
    removeEventListener(type, callback, options) {
      const capture = options === true || !!options?.capture
      const i = listeners.findIndex(
        l => l.type === type && l.callback === callback && l.capture === capture
      )
      if (i >= 0) listeners.splice(i, 1)
    },
    emit(type, event = {}) {
      for (const capture of [true, false]) {
        listeners
          .filter(l => l.type === type && l.capture === capture)
          .forEach(l => l.callback(event))
      }
    },
  }
}

class ElementStub {
  constructor(selectors = []) {
    this.selectors = selectors
    this.captured = new Set()
  }
  closest(selector) {
    return selector.split(',').some(value => this.selectors.includes(value.trim())) ? this : null
  }
  getBoundingClientRect() {
    return { width: 1000 }
  }
  setPointerCapture(id) {
    this.captured.add(id)
  }
  hasPointerCapture(id) {
    return this.captured.has(id)
  }
  releasePointerCapture(id) {
    this.captured.delete(id)
  }
}

function pointer(overrides = {}) {
  return {
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    button: 0,
    buttons: 1,
    clientX: 200,
    clientY: 200,
    detail: 1,
    timeStamp: 0,
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
    ...overrides,
  }
}

function fixture(t, overrides = {}, dragOut = null) {
  const hooks = hookRunner(),
    window = eventTarget(),
    document = eventTarget()
  const timers = new Map(),
    pages = [],
    selected = [],
    closed = [],
    dragged = [],
    motions = []
  let timerId = 0
  window.setTimeout = fn => {
    timers.set(++timerId, fn)
    return timerId
  }
  window.clearTimeout = id => timers.delete(id)
  window.innerWidth = 1000
  window.innerHeight = 800
  document.visibilityState = 'visible'
  const viewport = new ElementStub(),
    background = new ElementStub()
  const globals = {
    crypto,
    window,
    document,
    performance: { now: () => 100 },
    Element: ElementStub,
    HTMLElement: ElementStub,
    getComputedStyle: () => ({ direction: viewport.direction ?? 'ltr' }),
  }
  const browserPointerCapture = load('./dragPointerCapture.ts', {}, globals)
  const track = { style: {} }
  const pageTrack = {
    ...new ElementStub(),
    offsetWidth: 1400,
    getBoundingClientRect: () => ({ width: 1400 }),
  }
  viewport.querySelector = selector => (selector === '[data-page-swipe-track]' ? pageTrack : null)
  hooks.react.useLayoutEffect = hooks.react.useEffect
  hooks.react.useCallback = fn => fn
  const modules = {
    'framer-motion': { useReducedMotion: () => viewport.reducedMotion ?? false },
    '../domain/pageSwipePolicy': swipePolicy,
    '../views/pageTranslationMotion': {
      writePageOffset,
      animatePageOffset(node, from, to, duration) {
        writePageOffset(node, from)
        let resolve
        const motion = {
          from,
          to,
          duration,
          finished: new Promise(r => {
            resolve = r
          }),
          cancel() {
            motion.cancelled = true
            resolve()
          },
          finish() {
            writePageOffset(node, to)
            resolve()
          },
        }
        motions.push(motion)
        return motion
      },
    },
    react: hooks.react,
    '../constants': constants,
    '../icon-grid/constants': constants,
    './dragPointerCapture': pointerCapture,
    './dragActivationPolicy': activation,
  }
  modules['./usePageSwipePreview'] = load('./usePageSwipePreview.ts', modules, globals)
  const { useMousePageSwipe } = load('./useMousePageSwipe.ts', modules, globals)
  const { usePointerDragController } = load('./usePointerDragController.ts', modules, globals)
  let useGridDragLifecycle
  if (dragOut) {
    Object.assign(modules, {
      './usePointerDragController': { usePointerDragController },
      './dragPointerCapture': browserPointerCapture,
      './dragFocus': dragFocus,
      '../domain/directIconDragOut': directDragOut,
      '@tauri-apps/api/core': { invoke: dragOut.command },
      '@tauri-apps/api/event': { listen: dragOut.listen },
      '../../icons/useIconDragOutEnabled': { useIconDragOutEnabled: dragOut.enabled },
      '../../icons/useIconDragOut': { useIconDragOut: () => dragOut.invoke },
    })
    modules['./useDirectIconDragOut'] = load('./useDirectIconDragOut.ts', modules, globals)
    modules['./gridPointerStart'] = load('./gridPointerStart.ts', modules, globals)
    useGridDragLifecycle = load('./useGridDragLifecycle.ts', modules, globals).useGridDragLifecycle
  }
  const { useLaunchpadSurfaceInteractions } = load(
    '../../launchpad/useLaunchpadSurfaceInteractions.ts',
    modules,
    globals
  )
  const params = {
    enabled: true,
    pageCount: 3,
    currentPage: 1,
    currentPageRef: { current: 1 },
    dragRef: { current: null },
    setCurrentPage: page => {
      pages.push(page)
      params.currentPage = page
    },
    clearEdgeSwitchTimer: () => {},
    ...overrides,
  }
  const pendingRef = { current: null }
  const pendingPointerCaptureTargetRef = { current: null }
  const itemTimer = { current: null }
  const itemById = new Map()
  const clearTimer = () => window.clearTimeout(itemTimer.current)
  const clearPending = () => {
    if (dragOut && pendingRef.current && !params.dragRef.current) {
      viewport.releasePointerCapture(pendingRef.current.pointerId)
    }
    pendingRef.current = null
    clearTimer()
  }
  const beginDrag = pending => {
    params.dragRef.current = { ...pending, draggingIds: [pending.itemId] }
    if (dragOut) viewport.setPointerCapture(pending.pointerId)
    dragged.push(pending)
    clearPending()
  }
  const controller = {
    pendingRef,
    dragRef: params.dragRef,
    pendingMoveTolerance: constants.DRAG_PENDING_MOVE_TOLERANCE,
    beginDragFnRef: { current: beginDrag },
    onDragMoveFnRef: { current: () => {} },
    flushDragMoveFnRef: { current: () => {} },
    finishDragFnRef: {
      current: () => {
        params.dragRef.current = null
      },
    },
    clearPendingFnRef: { current: clearPending },
    abortPendingFnRef: { current: clearPending },
    cancelDragFnRef: { current: clearPending },
  }
  const surfaceParams = {
    selectionMode: false,
    selectedIconKeys: [],
    setSelectedIconKeys: () => {},
    clearSelection: () => {},
    enterSelectionMode: () => selected.push(true),
    isInteractionLocked: false,
    hasSearchKeyword: false,
    isSearchPanelOpen: false,
    closeSearchPanel: () => {},
    windowMode: 'fullscreen',
    windowPersistentEnabled: false,
    isBackgroundCloseSuppressed: () => false,
    requestCloseLaunchpad: () => closed.push(true),
  }
  let swipe, surface, gridLifecycle
  const suppressClickUntilRef = { current: 0 }
  const render = () =>
    hooks.render(() => {
      // Deliberately register item drag first; paging must inspect it in capture phase.
      if (useGridDragLifecycle) {
        const controllerRefs = {
          beginDrag: controller.beginDragFnRef,
          onDragMove: controller.onDragMoveFnRef,
          flushDragMove: controller.flushDragMoveFnRef,
          finishDrag: controller.finishDragFnRef,
          clearPending: controller.clearPendingFnRef,
          abortPending: controller.abortPendingFnRef,
          cancelDrag: controller.cancelDragFnRef,
        }
        gridLifecycle = useGridDragLifecycle({
          pointerStart: {
            itemById,
            clearTimer,
            timerRef: itemTimer,
            dragOriginFocusRef: {},
            pendingPointerCaptureTargetRef,
          },
          pendingRef,
          dragRef: params.dragRef,
          controllerRefs,
          actions: Object.fromEntries(
            Object.entries(controllerRefs).map(([key, ref]) => [key, ref.current])
          ),
          pendingMoveTolerance: controller.pendingMoveTolerance,
          selectionMode: false,
          suppressClickUntilRef,
        })
        params.hasPendingDragOut = gridLifecycle.hasPendingDragOut
      } else {
        usePointerDragController(controller)
      }
      swipe = useMousePageSwipe(params)
      swipe.visual.trackRef.current = track
      surface = useLaunchpadSurfaceInteractions(surfaceParams)
    })
  render()
  const api = {
    pendingPointerCaptureTargetRef,
    params,
    controller,
    surfaceParams,
    globals,
    render,
    window,
    document,
    viewport,
    pages,
    selected,
    closed,
    dragged,
    motions,
    track,
    suppressClickUntilRef,
    visual: () => {
      render()
      return swipe.visual
    },
    down(options = {}) {
      const event = pointer({ target: background, currentTarget: viewport, ...options })
      swipe.handlers.onPointerDownCapture(event)
      if (!event.stopped) surface.handleBackgroundPointerDown(event)
      return event
    },
    downOnIcon(icon) {
      const target = dragOut ? viewport : new ElementStub(['[data-icon]'])
      target.selectors = ['[data-icon]']
      const event = api.down({ target })
      if (gridLifecycle) {
        itemById.set(icon.id, { kind: 'icon', icon })
        viewport.getBoundingClientRect = () => ({ left: 180, top: 180, width: 80, height: 80 })
        return gridLifecycle.handleTilePointerDown(event, icon.id)
      }
      const { pointerId, clientX: startX, clientY: startY } = event
      pendingRef.current = { pointerId, startX, startY }
      itemTimer.current = window.setTimeout(() => {
        if (pendingRef.current) beginDrag(pendingRef.current)
      })
    },
    move(x, y = 200, options = {}) {
      const event = pointer({ clientX: x, clientY: y, ...options })
      window.emit('pointermove', event)
      return event
    },
    up(x, y = 200, options = {}) {
      const event = pointer({ clientX: x, clientY: y, buttons: 0, ...options })
      window.emit('pointerup', event)
      surface.handleBackgroundPointerUp(event)
    },
    click(options = {}) {
      const event = pointer({ target: background, ...options })
      swipe.handlers.onClickCapture(event)
      if (!event.stopped) surface.handleBackgroundClick(event)
      return event
    },
    nativeDrag() {
      const event = pointer()
      swipe.handlers.onDragStartCapture(event)
      return event
    },
    elapseLongPress() {
      const callbacks = [...timers.values()]
      timers.clear()
      callbacks.forEach(fn => fn())
    },
    dispose: () => hooks.dispose(),
  }
  t.after(api.dispose)
  return api
}

export { ElementStub, fixture, pointer }
