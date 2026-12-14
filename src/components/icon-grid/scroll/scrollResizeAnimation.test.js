import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { getId } from '../model.ts'
import { DROP_LANDING_DURATION_MS } from '../domain/dropLandingMotion.ts'
import { buildScrollGroupEntries } from './scrollGroupLayout.ts'

async function loadHook(path) {
  const url = new URL(path, import.meta.url)
  const code = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const names = [...code.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1])
  const modules = Object.fromEntries(
    await Promise.all(
      names
        .filter(name => name.startsWith('.'))
        .map(async name => [name, await import(new URL(`${name}.ts`, url))])
    )
  )
  return overrides => {
    const exports = {}
    runInNewContext(code, {
      exports,
      window: globalThis.window,
      document: globalThis.document,
      performance,
      require: name => overrides[name] ?? modules[name],
    })
    return Object.values(exports)[0]
  }
}
const loadResize = await loadHook('../hooks/useGridItemResizeController.ts')
const loadWorkflow = await loadHook('./useScrollableOuterGridDragWorkflow.ts')
const loadLegacyAnimations = await loadHook('./useScrollableGridReorderAnimations.ts')

function hooks() {
  const cells = [],
    effects = []
  let cursor = 0
  const dependenciesChanged = (previous, next) =>
    !previous || !next || next.some((value, i) => value !== previous[i])
  const effect = (callback, deps) => {
    const index = cursor++
    if (!dependenciesChanged(cells[index]?.deps, deps)) return
    effects.push(() => {
      cells[index]?.cleanup?.()
      cells[index] = { deps, cleanup: callback() }
    })
  }
  return {
    react: {
      useRef: initial => (cells[cursor++] ??= { current: initial }),
      useState: initial => {
        const index = cursor++
        if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial
        return [
          cells[index],
          value => {
            cells[index] = typeof value === 'function' ? value(cells[index]) : value
          },
        ]
      },
      useMemo: (callback, deps) => {
        const index = cursor++
        if (dependenciesChanged(cells[index]?.deps, deps))
          cells[index] = { deps, value: callback() }
        return cells[index].value
      },
      useEffect: effect,
      useLayoutEffect: effect,
    },
    render: callback => {
      cursor = 0
      return callback()
    },
    flush: () => {
      effects.splice(0).forEach(callback => callback())
    },
    dispose: () => cells.forEach(cell => cell?.cleanup?.()),
  }
}

function fixture(t, kind, reducedMotion = false, scale = 1) {
  const oldWindow = globalThis.window,
    oldDocument = globalThis.document
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 1,
    clearTimeout() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    matchMedia: () => ({ matches: reducedMotion }),
    getComputedStyle: node => node.style,
  }
  globalThis.document = { addEventListener() {}, removeEventListener() {} }
  t.after(() => {
    globalThis.window = oldWindow
    globalThis.document = oldDocument
  })
  const resized =
    kind === 'folder'
      ? { kind, id: 'resized', name: 'Folder', size: '1x1', children: [] }
      : { kind, key: 'resized', icon: {} }
  const items = [
    resized,
    ...Array.from({ length: 10 }, (_, i) => ({ kind: 'icon', key: `neighbor-${i}`, icon: {} })),
  ]
  let ids = items.map(getId)
  const nodes = new Map(),
    animations = []
  const external = { current: null }
  const resizeHooks = hooks(),
    workflowHooks = hooks(),
    legacyHooks = hooks()
  const useResize = loadResize({ react: resizeHooks.react })
  const useWorkflow = loadWorkflow({
    react: workflowHooks.react,
    'framer-motion': { useReducedMotion: () => reducedMotion },
    '@dnd-kit/core': { useSensor() {}, useSensors() {} },
    '@dnd-kit/sortable': {},
  })
  const useLegacyAnimations = loadLegacyAnimations({ react: legacyHooks.react })
  const legacyParams = {
    tileRefs: { current: nodes },
    folderTileRefs: { current: new Map() },
    pageItems: ids,
    currentPage: 0,
    columns: 4,
    itemWidth: 96,
    itemHeight: 110,
    launchpadGridViewMode: 'scroll',
    openFolder: null,
    folderRenderOrder: [],
    folderColumns: 4,
    folderItemWidth: 96,
    folderItemHeight: 110,
    dropImpact: null,
  }
  const params = {
    items,
    itemsRef: { current: items },
    dockKeysRef: { current: [] },
    dockEnabled: false,
    outerSlotsRef: { current: [...ids, ...Array(16 - ids.length).fill(null)] },
    columns: 4,
    pageSizeRef: { current: 16 },
    layoutDimensionsTracker: { read: () => ({ columns: 4, pageSize: 16 }) },
    setItems: items => {
      params.items = items
    },
    setOuterSlots: slots => {
      params.outerSlotsRef.current = slots
    },
    onBeforeLayoutChange: () => {
      external.current = new Map([...nodes].map(([id, node]) => [id, node.getBoundingClientRect()]))
    },
  }
  const render = () => {
    const resize = resizeHooks.render(() => useResize(params))
    const entries = buildScrollGroupEntries(ids, resize.renderItemById, 4)
    const workflow = workflowHooks.render(() =>
      useWorkflow({
        containerRef: { current: null },
        onCommitItemOrder() {},
        committedEntries: entries,
        committedItemIds: ids,
        activeItemById: resize.renderItemById,
        activeSection: { groupId: 'group' },
        layoutColumns: 4,
        itemWidth: 96,
        itemHeight: 110,
        gridGap: 8,
        externalGridFlipPositionsRef: external,
        reorderAnimationMs: 300,
      })
    )
    for (const entry of entries) {
      let node = nodes.get(entry.id)
      if (!node) {
        node = {
          style: {},
          classList: { contains: () => false },
          getAnimations: () =>
            animations
              .filter(animation => animation.id === entry.id && !animation.cancelled)
              .map(animation => ({ id: animation.options.id, cancel: animation.cancel })),
          querySelector: () => null,
          offsetWidth: 96,
          offsetHeight: 110,
          left: 0,
          top: 0,
          dx: 0,
          dy: 0,
          getBoundingClientRect() {
            return {
              left: (this.left + this.dx) * scale,
              top: (this.top + this.dy) * scale,
              width: this.offsetWidth * scale,
              height: this.offsetHeight * scale,
            }
          },
          animate(frames, options) {
            const [x, y] = frames[0].transform.match(/-?[\d.]+(?=px)/g).map(Number)
            this.dx = x
            this.dy = y
            const animation = new EventTarget()
            Object.assign(animation, {
              id: entry.id,
              frames,
              options,
              cancelled: false,
              cancel: () => {
                animation.cancelled = true
                this.dx = this.dy = 0
                animation.dispatchEvent(new Event('cancel'))
                animation.oncancel?.()
              },
            })
            animations.push(animation)
            return animation
          },
        }
        nodes.set(entry.id, node)
      }
      node.left = entry.col * 104
      node.top = entry.row * 118
      node.offsetWidth = entry.span.cols * 104 - 8
      node.offsetHeight = entry.span.rows * 118 - 8
      workflow.gridItemRefs.current.set(entry.id, node)
    }
    workflowHooks.flush()
    legacyHooks.render(() => useLegacyAnimations(legacyParams))
    legacyHooks.flush()
    return { ...resize, workflow }
  }
  t.after(() => workflowHooks.dispose())
  t.after(() => legacyHooks.dispose())
  const sampleMotion = progress =>
    nodes.forEach(node => {
      node.dx *= 1 - progress
      node.dy *= 1 - progress
    })
  return {
    render,
    params,
    nodes,
    animations,
    external,
    sampleMotion,
    id: ids[0],
    legacyParams,
    reorder(next) {
      params.onBeforeLayoutChange()
      ids = next
    },
  }
}

test('scroll pointer release follows the final drag position instead of jumping to the slot', context => {
  const grid = fixture(context, 'icon')
  const { workflow } = grid.render()
  const source = grid.nodes.get(grid.id)
  const surfaces = []
  for (const [id, node] of grid.nodes) {
    const surface = {
      offsetWidth: 64,
      offsetHeight: 64,
      animate(frames, options) {
        surfaces.push({ id, frames, options })
        return { cancel() {} }
      },
    }
    node.querySelector = selector => (selector.includes('.icon-image') ? surface : null)
  }
  const target = {
    closest: selector => (selector === '[data-scroll-sortable-id]' ? source : null),
  }
  const container = {
    contains: node => node === source,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    setPointerCapture() {},
    hasPointerCapture: () => false,
  }
  source.dataset = { scrollSortableId: grid.id }
  source.cloneNode = () => ({
    style: {},
    querySelectorAll: () => [],
    classList: { add() {} },
    setAttribute() {},
    remove() {},
  })
  globalThis.document.body = { appendChild() {} }
  globalThis.document.elementFromPoint = () => ({
    closest: selector => (selector === '[data-scroll-grid-inner]' ? container : null),
  })
  workflow.gridElementRef.current = container
  const event = {
    target,
    currentTarget: container,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    clientX: 24,
    clientY: 30,
    preventDefault() {},
  }
  workflow.handleGridPointerDown(event)
  workflow.handleGridPointerMove({ ...event, clientX: 40 })
  grid.render().workflow.handleGridPointerUp({ ...event, clientX: 58, clientY: 42 })
  grid.render()
  const landing = grid.animations.find(animation => animation.id === grid.id)
  assert.equal(landing.frames[0].transform, 'translate(34px, 12px)')
  assert.equal(landing.frames.at(-1).transform, 'translate(0px, 0px)')
  assert.equal(landing.options.duration, DROP_LANDING_DURATION_MS)
  assert.equal(landing.options.easing, 'linear')
  assert.ok(surfaces.length > 1)
  for (const surface of surfaces) {
    const tile = grid.animations.find(animation => animation.id === surface.id)
    assert.ok(tile.frames.every(frame => /^translate\([^)]+\)$/.test(frame.transform)))
    assert.equal(tile.options.duration, surface.options.duration)
    assert.ok(surface.frames.some(frame => frame.scale !== '1 1'))
    assert.equal(surface.frames.at(-1).scale, '1 1')
  }
})

for (const kind of ['icon', 'folder']) {
  test(`${kind}: scroll resize animates neighbors from the displayed positions through growth, retarget and cancel`, t => {
    const h = fixture(t, kind)
    h.render().actions.preview(h.id, '2x2')
    assert.ok(h.external.current, 'resize must capture before React changes the grid')
    h.render()
    assert.ok(h.animations.some(animation => animation.id === 'neighbor-0'))
    assert.equal(
      h.nodes.get('neighbor-0').getBoundingClientRect().left,
      104,
      'first frame retains original position'
    )
    assert.equal(h.nodes.get('neighbor-0').left, 208, 'CSS grid already owns the new destination')
    for (const size of ['1x2', '2x1']) {
      h.sampleMotion(0.5)
      const before = h.nodes.get('neighbor-0').getBoundingClientRect()
      h.render().actions.preview(h.id, size)
      h.render()
      assert.deepEqual(
        h.nodes.get('neighbor-0').getBoundingClientRect(),
        before,
        'retarget starts at the visible pose'
      )
    }
    h.sampleMotion(0.5)
    const beforeCancel = h.nodes.get('neighbor-0').getBoundingClientRect()
    h.render().actions.cancel()
    h.render()
    assert.deepEqual(h.nodes.get('neighbor-0').getBoundingClientRect(), beforeCancel)
    assert.equal(
      h.nodes.get('neighbor-0').left,
      104,
      'cancel animates back to the committed layout'
    )
    assert.equal(h.params.items[0].size ?? '1x1', '1x1')
  })
  test(`${kind}: releasing a resize preserves in-flight motion and commits the preview size`, t => {
    const h = fixture(t, kind)
    h.render().actions.preview(h.id, '2x2')
    h.render()
    h.sampleMotion(0.6)
    const before = h.nodes.get('neighbor-0').getBoundingClientRect()
    const animationCount = h.animations.length
    h.render().actions.commit(h.id, '2x2')
    assert.equal(h.render().plan, null)
    assert.equal(h.params.items[0].size, '2x2')
    assert.deepEqual(h.nodes.get('neighbor-0').getBoundingClientRect(), before)
    assert.equal(h.nodes.get('neighbor-0').left, 208)
    assert.equal(
      h.animations.length,
      animationCount,
      'release must continue the existing animation'
    )
  })
}

test('scroll resize honors reduced motion without dropping the new layout or its rollback', t => {
  const h = fixture(t, 'folder', true)
  h.render().actions.preview(h.id, '2x2')
  h.render()
  assert.equal(h.nodes.get('neighbor-0').left, 208)
  assert.equal(h.animations.length, 0)
  h.render().actions.cancel()
  h.render()
  assert.equal(h.nodes.get('neighbor-0').left, 104)
  assert.equal(h.external.current, null)
})

test('scroll reorder translates in local pixels while the grid is scaled for editing', t => {
  const h = fixture(t, 'icon', false, 0.97)
  h.render().actions.preview(h.id, '2x2')
  h.render()
  assert.ok(Math.abs(h.nodes.get('neighbor-0').getBoundingClientRect().left - 104 * 0.97) < 1e-9)
  h.sampleMotion(0.5)
  const before = h.nodes.get('neighbor-0').getBoundingClientRect()
  h.render().actions.preview(h.id, '1x2')
  h.render()
  const after = h.nodes.get('neighbor-0').getBoundingClientRect()
  assert.ok(Math.abs(after.left - before.left) < 1e-9)
  assert.ok(Math.abs(after.top - before.top) < 1e-9)
})

for (const scale of [1, 0.97]) {
  test(`scroll drag release at scale ${scale} preserves running neighbor motion without replaying a paged impact`, t => {
    const h = fixture(t, 'icon', false, scale)
    h.render()
    const original = [...h.legacyParams.pageItems]
    const order = [...original.slice(1, 7), original[0], ...original.slice(7)]
    h.reorder(order)
    h.legacyParams.pageItems = original.map(id => (id === h.id ? null : id))
    h.render()
    assert.ok(h.animations.length > 0, 'reordering must still animate the displaced icons')
    h.sampleMotion(0.6)
    const before = new Map([...h.nodes].map(([id, node]) => [id, node.getBoundingClientRect()]))
    const animationCount = h.animations.length
    h.params.onBeforeLayoutChange()
    h.legacyParams.pageItems = order
    h.legacyParams.dropImpact = { sequence: 1, itemId: h.id, targetId: h.id }
    h.render()
    assert.equal(h.animations.length, animationCount, 'release must not restart grid animations')
    assert.ok(h.animations.every(animation => !animation.cancelled))
    for (const [id, rect] of before) assert.deepEqual(h.nodes.get(id).getBoundingClientRect(), rect)
  })
}

test('shared scroll landing replaces only its own reflow and never restarts on render', context => {
  const grid = fixture(context, 'icon')
  grid.render()
  const order = [...grid.legacyParams.pageItems]
  order.push(order.shift())
  grid.reorder(order)
  grid.render()
  const reflow = grid.animations.find(animation => animation.id === grid.id)
  assert.ok(reflow.options.duration > DROP_LANDING_DURATION_MS)
  const neighbors = grid.animations.filter(animation => animation.id !== grid.id)
  grid.legacyParams.dropLanding = { draggingIds: [grid.id], pointerX: 142, pointerY: 112 }
  grid.legacyParams.dropImpact = { sequence: 1, itemId: grid.id, targetId: grid.id }
  grid.render()
  assert.equal(reflow.cancelled, true)
  assert.ok(neighbors.every(animation => !animation.cancelled))
  const landing = grid.animations.at(-1)
  assert.equal(landing.id, grid.id)
  assert.equal(landing.options.duration, DROP_LANDING_DURATION_MS)
  assert.equal(landing.frames.at(-1).transform, 'translate3d(0px, 0px, 0) scale(1, 1)')
  grid.render()
  assert.equal(grid.animations.at(-1), landing)
  assert.equal(landing.cancelled, false)
  grid.legacyParams.dropLanding = null
  grid.render()
  assert.equal(landing.cancelled, true)
})

test('scroll release does not bounce stationary neighbors even if legacy page indices change', t => {
  const h = fixture(t, 'folder')
  h.render()
  const order = [...h.legacyParams.pageItems]
  h.legacyParams.pageItems = [...order.slice(5), ...order.slice(0, 5)]
  h.legacyParams.dropImpact = { sequence: 1, itemId: h.id, targetId: h.id }
  h.render()
  assert.equal(h.animations.length, 0)
})

test('the legacy paged fallback retains its landing response and respects reduced motion', t => {
  for (const reducedMotion of [false, true]) {
    const h = fixture(t, 'icon', reducedMotion)
    h.legacyParams.launchpadGridViewMode = 'paged'
    h.render()
    h.legacyParams.dropImpact = { sequence: 1, itemId: h.id, targetId: h.id }
    h.render()
    assert.equal(
      h.animations.some(animation => animation.id === h.id),
      !reducedMotion
    )
  }
})
