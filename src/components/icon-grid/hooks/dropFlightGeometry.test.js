import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { getId } from '../model.ts'
import { DROP_LANDING_DURATION_MS } from '../domain/dropLandingMotion.ts'
import { animateGridDropLanding } from '../views/dropImpactMotion.ts'

// Load real commit hooks and domain policies; control only React, DOM reads and animation clocks.
async function compileHook(path) {
  const url = new URL(path, import.meta.url)
  const code = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText
  const imports = [...code.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1])
  const modules = Object.fromEntries(
    await Promise.all(
      imports
        .filter(name => name.startsWith('.'))
        .map(async name => [name, await import(new URL(`${name}.ts`, url))])
    )
  )
  return (overrides, globals) => {
    const exports = {}
    runInNewContext(code, {
      ...globals,
      exports,
      require: name => overrides[name] ?? modules[name],
    })
    return Object.values(exports)[0]
  }
}

const hooks = {
  paged: await compileHook('./useDragDropCommit.ts'),
  scroll: await compileHook('../scroll/useScrollableDragDropCommit.ts'),
}

class Matrix {
  constructor(transform) {
    const values = transform.slice(7, -1).split(',').map(Number)
    ;[this.a, this.b, this.c, this.d, this.m41, this.m42] = values
    this.is2D = true
  }
}

function installDom(t) {
  const frames = [],
    timers = []
  const globals = {
    DOMMatrixReadOnly: Matrix,
    window: {
      matchMedia: () => ({ matches: false }),
      getComputedStyle: node => node.style,
      setTimeout: (callback, delay) => {
        callback.delay = delay
        timers.push(callback)
        return callback
      },
      clearTimeout(callback) {
        const index = timers.indexOf(callback)
        if (index >= 0) timers.splice(index, 1)
      },
    },
    requestAnimationFrame: callback => {
      frames.push(callback)
      return callback
    },
    cancelAnimationFrame(callback) {
      const index = frames.indexOf(callback)
      if (index >= 0) frames.splice(index, 1)
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    })
  }
  return { globals, frames, timers }
}

const origin = { x: 600, y: 350 }

function scaleRect(rect, scale) {
  return {
    left: origin.x + (rect.left - origin.x) * scale,
    top: origin.y + (rect.top - origin.y) * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  }
}

function animationTarget() {
  return {
    animations: [],
    animate(frames, options) {
      const animation = new EventTarget()
      Object.assign(animation, {
        frames,
        options,
        cancelled: false,
        cancel() {
          this.cancelled = true
          this.dispatchEvent(new Event('cancel'))
          this.oncancel?.()
        },
      })
      this.animations.push(animation)
      return animation
    },
  }
}

function tileFixture(rect, { measuredScale, translation = { x: 12, y: -8 } }, kind) {
  const widget = kind === 'widget'
  const surface = { ...rect, left: rect.left + translation.x, top: rect.top + translation.y }
  const tile = widget
    ? surface
    : {
        left: surface.left - 12,
        top: surface.top - 6,
        width: surface.width + 24,
        height: surface.height + 38,
      }
  const artwork = {
    ...animationTarget(),
    offsetWidth: rect.width,
    offsetHeight: rect.height,
    getBoundingClientRect: () => scaleRect(surface, measuredScale),
  }
  return {
    ...animationTarget(),
    artwork: widget ? null : artwork,
    offsetWidth: tile.width,
    getAnimations: () => [],
    getBoundingClientRect: () => scaleRect(tile, measuredScale),
    querySelector(selector) {
      if (kind === 'folder' && selector.includes('[data-folder-visual-body]')) {
        return { getBoundingClientRect: artwork.getBoundingClientRect }
      }
      const key = kind === 'folder' ? '[data-folder-tile-material]' : '.icon-image'
      return selector.includes(key) ? this.artwork : null
    },
    style: { transform: `matrix(1,0,0,1,${translation.x},${translation.y})` },
  }
}

function reactHarness() {
  const cells = []
  let cursor = 0
  return {
    react: {
      useEffect() {},
      useRef(value) {
        return (cells[cursor++] ??= { current: value })
      },
      useState(initial) {
        const index = cursor++
        if (!(index in cells)) cells[index] = initial
        return [
          cells[index],
          value => {
            cells[index] = typeof value === 'function' ? value(cells[index]) : value
          },
        ]
      },
    },
    render(hook, props) {
      cursor = 0
      return hook(props)
    },
  }
}

function dropFixture(items, geometry) {
  const draggingIds = items.map(getId)
  const slots = [...draggingIds, ...Array(64 - items.length).fill(null)]
  const session = {
    context: 'outer',
    sourceFolderId: null,
    pointerId: 1,
    dragStartedAt: 0,
    draggingId: draggingIds[0],
    draggingItem: items[0],
    draggingIds,
    pointerX: 450,
    pointerY: 320,
    offsetX: 0,
    offsetY: 0,
    workingOrder: slots,
    sourceSlotIndex: 0,
    previewSlotIndex: 16,
    dockPreviewIndex: null,
    hoverTargetId: null,
    hoverZone: null,
    hoverIou: 0,
    folderPreviewTargetId: null,
    initialCenters: {},
  }
  const rects = items.map((item, index) => ({
    left: 200 + index * 300,
    top: 180 + index * 100,
    width:
      item.kind === 'folder'
        ? Number(item.size[0]) * 96 - 8
        : item.kind === 'widget'
          ? item.spanX * 96
          : 64 + (Number(item.size?.[0] ?? 1) - 1) * 96,
    height:
      item.kind === 'folder'
        ? Number(item.size[2]) * 110 - 42
        : item.kind === 'widget'
          ? item.spanY * 110
          : 64 + (Number(item.size?.[2] ?? 1) - 1) * 110,
  }))
  const props = {
    reorderAnimationMs: 220,
    iconConfig: { imgSize: 64 },
    columns: 8,
    pageSizeRef: { current: 64 },
    itemsRef: { current: items },
    outerSlotsRef: { current: slots },
    dockKeysRef: { current: [] },
    hotseatEntriesRef: { current: [] },
    dragRef: { current: session },
    tileRefs: {
      current: new Map(
        items.map((item, index) => [getId(item), tileFixture(rects[index], geometry, item.kind)])
      ),
    },
    setItems() {},
    setOuterSlots() {},
    setDockKeys() {},
    setHotseatEntries() {},
    setDragState() {},
    clearEdgeSwitchTimer() {},
    resolveNearestDropOrderByContext: () => slots,
    resolveNearestSlotIndexByContext: () => 16,
  }
  return { props, rects, session }
}

function assertLanding(tile, rect, session, scale, index) {
  assert.equal(tile.animations.length, 1)
  const [{ frames, options }] = tile.animations
  assert.equal(options.duration, DROP_LANDING_DURATION_MS)
  assert.equal(options.fill, undefined)
  const [deltaX, deltaY] = frames[0].transform.match(/-?[\d.]+(?=px)/g).map(Number)
  const target = scaleRect(rect, scale)
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8)
  close(target.left + target.width / 2 + deltaX * scale, session.pointerX)
  close(target.top + target.height / 2 + deltaY * scale, session.pointerY)
  assert.ok(frames.every(frame => !('opacity' in frame) && !('filter' in frame)))
  if (!tile.artwork) {
    const [originX, originY] = frames[0].transformOrigin.split(' ').map(parseFloat)
    close(originX, rect.width / 2)
    close(originY, rect.height / 2)
    assert.equal(frames.at(-1).transform, 'translate3d(0px, 0px, 0) scale(1, 1)')
    return
  }
  assert.equal(tile.artwork.animations.length, 1)
  const [shape] = tile.artwork.animations
  assert.deepEqual(shape.options, options)
  assert.equal(frames.at(-1).transform, 'translate(0px, 0px)')
  for (const [step, frame] of frames.entries()) {
    assert.match(frame.transform, /^translate\([^)]+\)$/)
    assert.equal(frame.scale, undefined)
    assert.equal(frame.rotate, undefined)
    assert.equal(shape.frames[step].offset, frame.offset)
    assert.equal(shape.frames[step].easing, frame.easing)
    assert.equal(shape.frames[step].transform, undefined)
  }
  const scales = shape.frames.map(frame => frame.scale.split(' ').map(Number))
  close(scales[0][0] * scale, index === 0 ? 1 : 0.96 - (index - 1) * 0.04)
  assert.ok(scales[1][1] < 1 && scales[2][1] > 1)
  assert.deepEqual(scales.at(-1), [1, 1])
}

const icon = (key, size) => ({ kind: 'icon', key, size, icon: { name: key, path: key } })
const folder = size => ({ kind: 'folder', id: 'folder', size, name: 'Folder', children: [] })
const widget = span => ({
  kind: 'widget',
  id: 'widget',
  label: 'Widget',
  provider: 'test',
  spanX: span,
  spanY: span,
  minSpanX: 1,
  minSpanY: 1,
  maxSpanX: 2,
  maxSpanY: 2,
})

for (const [mode, createHook] of Object.entries(hooks)) {
  for (const translation of [
    { x: 0, y: 0 },
    { x: 12, y: -8 },
  ]) {
    test(`${mode}: actual tiles settle without swapping after a ${translation.x}px reorder`, t => {
      const { globals, frames, timers } = installDom(t)
      for (const measuredScale of [0.97, 0.985, 1]) {
        for (const items of [
          [icon('a')],
          [icon('a'), icon('b')],
          [folder('2x2'), icon('a')],
          [widget(1)],
          [widget(2)],
          [widget(2), folder('1x1'), icon('a', '2x2')],
          ...['1x1', '1x2', '2x1', '2x2'].map(size => [folder(size)]),
          ...['1x2', '2x1', '2x2'].flatMap(size => [
            [icon('a', size)],
            [icon('a', size), icon('b', size)],
          ]),
        ]) {
          const { props, rects, session } = dropFixture(items, { translation, measuredScale })
          const react = reactHarness()
          const hook = createHook(
            { react: react.react, 'framer-motion': { useReducedMotion: () => false } },
            globals
          )
          assert.equal(react.render(hook, props).finishDrag(1), true)
          assert.equal(props.dragRef.current, null)
          const result = react.render(hook, props)
          assert.equal(result.hiddenOuterItemIds.length, 0, 'real tiles are visible at release')
          assert.equal(frames.length, 0, 'no empty frame between drag and landing')
          const cleanup = animateGridDropLanding(props.tileRefs.current, result.dropLanding)
          items.forEach((item, index) => {
            const tile = props.tileRefs.current.get(getId(item))
            assertLanding(tile, rects[index], session, measuredScale, index)
            tile.animations[0].onfinish()
          })
          cleanup()
          assert.equal(react.render(hook, props).hiddenOuterItemIds.length, 0)
          assert.equal(timers.length, 0, 'no timed handoff to a different rendering')
        }
      }
    })
  }
}

for (const [mode, createHook] of Object.entries(hooks)) {
  test(`${mode}: folder merge keeps the target preview visible until committing its original size`, t => {
    const { globals, timers } = installDom(t)
    for (const size of ['1x1', '1x2', '2x1', '2x2']) {
      const source = icon('source', '2x2')
      const target = icon('target', size)
      const { props, session } = dropFixture([source, target], { editing: false, measuredScale: 1 })
      session.draggingIds = ['source']
      session.folderPreviewTargetId = 'target'
      const slotRect = { left: 320, top: 240, width: 32, height: 32 }
      props.tileRefs.current.set('target', {
        querySelector: selector => {
          assert.equal(selector, '[data-folder-create-drop-slot]')
          return { getBoundingClientRect: () => slotRect, closest: () => null }
        },
      })
      const react = reactHarness()
      const hook = createHook(
        { react: react.react, 'framer-motion': { useReducedMotion: () => false } },
        globals
      )
      assert.equal(react.render(hook, props).finishDrag(1), true)
      const pending = react.render(hook, props)
      assert.equal(pending.folderPreviewFreezeTargetId, 'target')
      assert.equal(pending.hiddenOuterItemIds.includes('target'), false)
      assert.equal(pending.folderDropFlight.endX, 336)
      assert.equal(pending.folderDropFlight.endY, 256)
      assert.ok(timers[0].delay >= props.reorderAnimationMs)
      assert.equal(props.itemsRef.current.includes(target), true)
      timers.shift()()
      const folder = props.itemsRef.current.find(item => item.kind === 'folder')
      assert.equal(folder.size, size)
      assert.equal(props.outerSlotsRef.current[1], getId(folder))
      const committed = react.render(hook, props)
      assert.equal(committed.folderDropFlight, null)
      assert.equal(committed.folderPreviewFreezeTargetId, null)
      assert.equal(committed.hiddenOuterItemIds.length, 0)
      timers.splice(0)
    }
  })
}

for (const [mode, createHook] of Object.entries(hooks)) {
  test(`${mode}: interrupting a landing only cancels tiles that are still moving`, t => {
    const { globals, frames, timers } = installDom(t)
    const { props } = dropFixture([icon('a'), folder('2x2'), widget(2)], { measuredScale: 1 })
    const react = reactHarness()
    const hook = createHook(
      { react: react.react, 'framer-motion': { useReducedMotion: () => false } },
      globals
    )
    react.render(hook, props).finishDrag(1)
    const pending = react.render(hook, props)
    const tiles = props.tileRefs.current
    tiles.delete(getId(widget(2)))
    const cleanup = animateGridDropLanding(tiles, pending.dropLanding)
    const [finished, running] = [...tiles.values()].map(tile => tile.animations[0])
    finished.onfinish()
    pending.resetDropVisuals()
    cleanup()
    const result = react.render(hook, props)
    assert.equal(finished.cancelled, false)
    assert.equal(running.cancelled, true)
    assert.equal(tiles.get('a').artwork.animations[0].cancelled, false)
    assert.equal(tiles.get(getId(folder('2x2'))).artwork.animations[0].cancelled, true)
    assert.equal(result.dropLanding, null)
    assert.equal(result.hiddenOuterItemIds.length, 0)
    assert.equal(timers.length, 0)
    assert.equal(frames.length, 0)
  })

  test(`${mode}: reduced motion restores all item kinds without a flight or hidden interval`, t => {
    const { globals, frames, timers } = installDom(t)
    for (const items of [
      [icon('a')],
      [icon('a', '2x2')],
      [folder('2x2')],
      [widget(1)],
      [icon('a'), icon('b')],
    ]) {
      const { props } = dropFixture(items, { editing: false, measuredScale: 1 })
      const react = reactHarness()
      const hook = createHook(
        { react: react.react, 'framer-motion': { useReducedMotion: () => true } },
        globals
      )
      react.render(hook, props).finishDrag(1)
      const result = react.render(hook, props)
      assert.equal(result.dropLanding, null)
      assert.equal(result.hiddenOuterItemIds.length, 0)
      assert.equal(timers.length, 0)
      assert.equal(frames.length, 0)
    }
  })
}
