import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as protocol from './protocol.ts'
import { previewCoverage } from './coverage.ts'

test('CAP-04: local preview gestures have acceptance IDs and an explicit CLI boundary', () => {
  assert.deepEqual(
    previewCoverage.map(c => c.key),
    [
      'entry.background',
      'entry.icon',
      'entry.folder',
      'entry.group',
      'entry.selection',
      'preview.measure',
      'preview.edit',
      'preview.dismiss',
      'preview.review',
    ]
  )
  for (const c of previewCoverage) {
    assert.ok(c.gap.zh && c.gap.en && c.tests[1])
    assert.equal(c.desktopGoCli.length, 0)
  }
})
import * as probes from './measurement.ts'
import { captureEntry } from './entry.ts'
import { F1, F2 } from '../contracts/tests/fixtures.ts'
import { createPlanCoordinator } from '../plans/index.ts'
import * as baseline from '../groups/baseline.ts'
import * as projection from '../groups/dockProjection.ts'
import { targetGrid } from '../settings/plan.ts'
import { settingDefaults } from '../settings/catalog.ts'

function load(name, modules, globals = {}) {
  const code = ts.transpileModule(readFileSync(new URL(name, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  runInNewContext(code, {
    exports,
    crypto,
    structuredClone,
    ...globals,
    require: name => {
      assert.ok(name in modules, name)
      return modules[name]
    },
  })
  return exports
}

test('F2: identity survives duplicate group titles, selection replacement and missing targets', () => {
  const ids = ['git', 'steam']
  const entry = captureEntry('scroll', 'home', ids)
  ids.splice(0, 2, 'browser')
  assert.deepEqual(entry.selectedIds, ['git', 'steam'])
  const group = captureEntry('scroll', 'home', [], { kind: 'group', id: F2.sameName[1].id })
  assert.equal(group.containerId, 'other')
  assert.equal(
    F2.only.some(g => g.id === group.containerId),
    false
  )
  assert.deepEqual(
    captureEntry('paged', 'page-2', [], { kind: 'folder', id: 'folder:fixed' }).selectedIds,
    ['folder:fixed']
  )
  assert.equal(captureEntry('paged', 'page-2', []).containerId, 'page-2')
})

test('preview selector is stable, prevents launch and restores live reads on exit', async () => {
  const { previewReader } = load('./store.ts', {
    react: { createContext: () => null },
    '../../../stores/iconStore': {},
  })
  let calls = 0
  const store = { iconSize: 'medium', dockEnabled: true, launchApp: async () => calls++ }
  const read = previewReader({ iconSize: 'small', dockEnabled: false })
  const next = read(store)
  assert.equal(next, read(store))
  assert.equal(next.iconSize, 'small')
  assert.equal(next.dockEnabled, false)
  await next.launchApp('synthetic')
  assert.equal(calls, 0)
  assert.equal(store.iconSize, 'medium')
  assert.equal(store.dockEnabled, true)
  const restored = previewReader(null)(store)
  assert.equal(restored, store)
  await restored.launchApp('synthetic')
  assert.equal(calls, 1)
})

test('revision, session and exact grid fences reject old measurements and edits', () => {
  const gate = new protocol.PreviewFence()
  const frame = { epoch: gate.epoch, seq: 1, ref: F1.first.plan }
  assert.ok(gate.take(frame))
  assert.ok(!gate.take(frame))
  assert.ok(gate.take({ ...frame, seq: 2, ref: F1.dragged.plan }))
  assert.ok(!gate.current(frame))
  assert.ok(!gate.take({ ...frame, seq: 3 }))
  gate.close()
  assert.ok(!gate.take({ ...frame, seq: 4, ref: F1.final.plan }))
  assert.equal(
    protocol.manualDelta(
      F1.first.preview,
      { ...F1.dragged.preview.draft, geometryKey: 'old' },
      true
    ).reason,
    'conflict'
  )
  const a = {},
    b = {},
    seen = []
  const stop = probes.observeGrid(a, value => seen.push(value))
  probes.gridProbe(a)(1)
  stop()
  probes.observeGrid(b, value => seen.push(value))
  probes.gridProbe(a)?.(2)
  probes.gridProbe(b)(3)
  assert.deepEqual(seen, [1, 3])
})

// Use the real request handlers, coordinator, projections and settings rules. Only
// webviews, React scheduling, the measured DOM and storage are synthetic.
async function windows(t) {
  const handlers = new Map(),
    messages = [],
    errors = [],
    plans = [],
    applies = [],
    reads = []
  const env = { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} }
  const globals = { window: env, document: { querySelector: () => null } }
  const port = label => ({
    async listen(event, fn) {
      const key = label + event
      handlers.set(key, fn)
      return () => handlers.delete(key)
    },
    async emitTo(to, event, data) {
      const payload = structuredClone(data)
      messages.push({ to, event, payload })
      await handlers.get(to + event)?.({ payload })
    },
    async onFocusChanged() {
      return () => {}
    },
  })
  const original = structuredClone(F1.initial),
    icons = ['git', 'steam', 'browser', 'vscode', 'pin'].map(id => ({ id, name: id, path: id }))
  const state = []
  let cleanup
  const react = {
    useState(x) {
      const i = state.length
      state.push(typeof x === 'function' ? x() : x)
      return [state[i], next => (state[i] = next)]
    },
    useRef: current => ({ current }),
    useCallback: f => f,
    useEffectEvent: f => f,
    useLayoutEffect() {},
    useEffect: f => (cleanup = f()),
  }
  const { usePlanPreview } = load(
    './usePlanPreview.ts',
    {
      react,
      '@tauri-apps/api/window': { getCurrentWindow: () => port('main') },
      '../../../lib/i18n': { translate: x => x },
      '../../../lib/hiddenIcons': { withHiddenEntry: icons => icons },
      '../../icon-grid/services/layoutStore': {
        readLayoutStrict: async mode => {
          reads.push(mode)
          return structuredClone(original[mode])
        },
      },
      '../groups/baseline': baseline,
      '../groups/dockProjection': projection,
      './appearance': { readAppearance: async () => undefined },
      './measurement': probes,
      './entry': { activeContainer: () => null },
      './protocol': protocol,
    },
    globals
  )
  usePlanPreview(icons, false, () => {}, 'medium')
  const { connectLaunchpadPreview } = load(
    './client.ts',
    {
      '@tauri-apps/api/window': { getCurrentWindow: () => port('ai') },
      '@tauri-apps/api/core': {
        invoke: async command => assert.equal(command, 'activate_main_window'),
      },
      '../settings/plan': { targetGrid },
      './protocol': protocol,
    },
    globals
  )
  let journal = { version: 1, revision: 0, records: [] },
    client
  const storage = {
    read: async () => structuredClone(journal),
    write: async next => {
      journal = next
    },
  }
  const pipeline = {
    measure: (settings, ref) => client.measure(settings, ref),
    build: async ({ ref, previous }) => {
      if (ref.revision > 1)
        assert.deepEqual(previous.draft.scrollGroups[0].itemIds, ['git', 'browser'])
      const step = [F1.first, F1.dragged, F1.final][ref.revision - 1]
      return { ...step.preview, actions: step.plan.diffs.filter(d => d.kind === 'action') }
    },
  }
  const coordinator = createPlanCoordinator({}, { storage, pipeline })
  const snapshot = {
    baseline: 'b5',
    revision: 1,
    saved: { ...settingDefaults, ...original.settings },
  }
  client = await connectLaunchpadPreview({
    plans: coordinator,
    snapshot: () => snapshot,
    onPlan: p => plans.push(p),
    onApply: p => applies.push(p),
    onDismiss() {},
    onError: e => errors.push(e),
  })
  let last,
    measured = F1.first.preview.measurement
  const clock = setInterval(() => {
    const view = state[0]
    if (!view || view === last) return
    last = view
    probes.gridProbe(view.layout)?.(measured)
  }, 3)
  t.after(async () => {
    clearInterval(clock)
    await client.dispose()
    cleanup()
  })
  return {
    client,
    coordinator,
    original,
    applies,
    plans,
    messages,
    errors,
    reads,
    snapshot,
    handlers,
    get view() {
      return state[0]
    },
    resize(next) {
      measured = next
      probes.gridProbe(state[0].layout)(next)
    },
  }
}
async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return
    await new Promise(r => setTimeout(r, 10))
  }
  assert.fail('timed out')
}
async function start(w) {
  const changes = F1.first.plan.diffs
  const result = await w.coordinator.create(F1.first.plan.context, {
    changes,
    layoutIds: changes.filter(d => d.kind === 'action').map(d => d.id),
  })
  assert.equal(result.ok, true, result.reason)
  await w.client.show(result.value)
  return result.value
}
test('P0-01/06: measured target mode, drag Git, remove theme and mode, cancel; neither layout nor settings change', async t => {
  const w = await windows(t)
  const first = await start(w)
  assert.equal(w.view.scope, 'scroll')
  assert.equal(w.view.request.grid.iconSize, 'small')
  assert.ok(w.reads.every(m => m === 'scroll'))
  const old = w.view
  old.edit({ ...F1.dragged.preview.draft, geometryKey: 'small' })
  await until(() => w.plans.length && w.client.isReady(w.plans[0]))
  const second = w.plans[0]
  assert.equal(second.revision, 2)
  const edit = w.messages.find(m => m.payload.action === 'edit')
  await w.handlers.get('ai' + protocol.channel)(edit)
  old.edit({ ...F1.first.preview.draft, geometryKey: 'small' })
  old.dismiss()
  const third = (
    await w.coordinator.revise(second, {
      remove: ['theme'],
      changes: [F1.final.plan.diffs.find(d => d.id === 'game')],
    })
  ).value
  await w.client.show(third)
  assert.equal(w.view.request.settings.target.themeMode, undefined)
  assert.deepEqual(w.view.layout.scrollGroups[0].itemIds, ['git', 'browser'])
  assert.equal(w.view.layout.scrollGroups[2].name, '娱乐')
  const fourth = (await w.coordinator.revise(third, { deselect: ['mode'] })).value
  assert.deepEqual(fourth.selectedDiffIds, ['size'])
  await w.client.show(fourth)
  assert.equal(w.view.scope, 'paged')
  assert.equal(w.view.request.grid.iconSize, 'small')
  await assert.rejects(w.client.requestApply(first), /conflict/)
  await w.client.requestApply(fourth)
  w.view.apply()
  await until(() => w.applies.length === 1)
  assert.equal(w.plans.length, 1)
  assert.equal(w.applies[0].revision, 4)
  await w.client.clear()
  assert.equal(w.view, null)
  assert.deepEqual(w.errors, [])
  assert.deepEqual(w.original, F1.initial)
})
test('P0-06: resizing preserves the previous Git edit and ignores old measurements', async t => {
  const w = await windows(t)
  await start(w)
  w.view.edit({ ...F1.dragged.preview.draft, geometryKey: 'small' })
  await until(() => w.plans.length === 1 && w.client.isReady(w.plans[0]))
  const old = probes.gridProbe(w.view.layout)
  w.resize({ ...F1.first.preview.measurement, geometryKey: 'new', columns: 5, width: 780 })
  await until(() => w.plans.length === 2 && w.client.isReady(w.plans[1]))
  old(F1.first.preview.measurement)
  assert.equal(w.view.request.measurement.columns, 5)
  assert.deepEqual(w.view.layout.scrollGroups[0].itemIds, ['git', 'browser'])
  assert.equal((await w.coordinator.preview(w.plans[1])).value.edits.length, 1)
  assert.deepEqual(w.errors, [])
})

test('CSS preview restores theme and opacity without replacing a newer external change', () => {
  const style = new Map([['--launchpad-icon-opacity', '1']])
  const classes = new Set()
  const root = {
    style: {
      [Symbol.iterator]: () => style.keys(),
      getPropertyValue: k => style.get(k) ?? '',
      setProperty: (k, v) => (v ? style.set(k, v) : style.delete(k)),
    },
    classList: {
      contains: k => classes.has(k),
      toggle: (k, yes) => (yes ? classes.add(k) : classes.delete(k)),
    },
    getAttribute: () => null,
  }
  const { paintPreview, previewBounds } = load(
    './appearance.ts',
    {
      '../../../lib/appearance': {},
      '../../../lib/theme': {
        previewTheme: m => {
          root.classList.toggle('dark', m === 'dark')
          return () => root.classList.toggle('dark', false)
        },
      },
      '../../../lib/settingsStore': {},
      '../../../types': { WINDOW_SIZE_CONFIG: { large: { width: 1600, height: 900 } } },
    },
    { document: { documentElement: root }, window: { innerWidth: 800, innerHeight: 450 } }
  )
  const restore = paintPreview({
    settings: { target: { themeMode: 'dark', iconOpacity: 50, iconCornerRadius: 6 } },
  })
  assert.ok(classes.has('dark'))
  assert.equal(style.get('--launchpad-icon-opacity'), '0.5')
  assert.equal(previewBounds('large', 'medium').zoom, 0.5)
  style.set('--launchpad-icon-corner-radius', '15%')
  restore()
  assert.ok(!classes.has('dark'))
  assert.equal(style.get('--launchpad-icon-opacity'), '1')
  assert.equal(style.get('--launchpad-icon-corner-radius'), '15%')
})

test('P0-09: closing the chat invalidates queued shows, edits, and measurements', async t => {
  const w = await windows(t)
  await start(w)
  const old = w.view,
    late = probes.gridProbe(old.layout)
  w.handlers.get('maindesktopgo:ai-closed')()
  late({ ...F1.first.preview.measurement, width: 321 })
  old.apply()
  old.edit(F1.dragged.preview.draft)
  await w.handlers.get('main' + protocol.channel)({ payload: { ...old.request, seq: 100 } })
  assert.equal(w.view, null)
  assert.equal(w.applies.length, 0)
  assert.equal(w.plans.length, 0)
  w.snapshot.baseline = F2.changedBaseline
  await assert.rejects(w.client.measure(old.request.settings, old.request.ref), /conflict/)
})
