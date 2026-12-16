import test from 'node:test'
import assert from 'node:assert/strict'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import {
  createAiOrganizeSession,
  loadAiOrganizeSessions,
  saveAiOrganizeSessions,
} from '../../lib/aiOrganizeSessions.ts'
import {
  beginSessionRun,
  draftSnapshot,
  selectSavedPlan,
  toLayoutDraft,
  updatePlan,
} from './aiSessionRun.ts'
import { renderModule } from './renderAiTestModule.js'

const layout = {
  items: [
    { type: 'icon', key: 'a' },
    { type: 'icon', key: 'b' },
  ],
  slots: ['a', 'b'],
  dockKeys: [],
}
const draft = { version: 'first', layout, websites: [], sourcePreview: { id: 'old', revision: 1 } }
const answer = { status: 'success', content: 'done' }
const settle = () => new Promise(resolve => setImmediate(resolve))

test('a finished plan selects its preview before the session write completes, plain chat creates none', async () => {
  const saved = Promise.withResolvers()
  const session = createAiOrganizeSession()
  const sessionsRef = { current: [session] }
  const activeSnapshotIdRef = { current: null }
  const selections = []
  const results = [{ content: 'done', draft }, { content: 'thanks' }]
  const { useAiOrganizeExecution } = renderModule(
    './useAiOrganizeExecution.ts',
    {
      react: {
        useState: value => [typeof value === 'function' ? value() : value, () => {}],
        useRef: current => ({ current }),
        useCallback: fn => fn,
        useEffect: () => {},
      },
      '@/lib/aiConfigStore': { loadAiConfig: async () => ({}), isAiConfigReady: () => true },
      './aiSessionRun': { beginSessionRun, draftSnapshot, toLayoutDraft },
      './aiReplyStream': {
        emptyReply: () => ({}),
        createAiReplyStream: () => ({ reset() {}, finish: () => ({}) }),
      },
      './piRuntime': { runPi: async () => results.shift() },
    },
    { AbortController }
  )
  const { run } = useAiOrganizeExecution({
    sessionsRef,
    activeSessionIdRef: { current: session.id },
    activeSnapshotIdRef,
    setPhase() {},
    setError() {},
    setEditingSnapshotId() {},
    commitSession: async next => {
      sessionsRef.current = [next]
      if (next.messages.at(-1).status === 'success') await saved.promise
    },
    activateSnapshot: (next, snapshot) => {
      activeSnapshotIdRef.current = snapshot.id
      selections.push([next.activeSnapshotId, snapshot.id])
    },
  })
  const first = run('organize')
  await settle()
  const latest = sessionsRef.current[0].snapshots.at(-1)
  assert.deepEqual(selections, [[latest.id, latest.id]])
  saved.resolve()
  assert.equal(await first, true)
  assert.equal(await run('hello'), true)
  assert.equal(selections.length, 1)
})

test('an open AI window is discovered on launchpad rebuild and close wins over a stale lookup', async () => {
  const listeners = new Map()
  let open
  let cleanup
  const stale = Promise.withResolvers()
  const windows = [{ label: 'ai' }, stale.promise, null]
  const { useAiWindowOpen } = renderModule('../launchpad/useAiWindowOpen.ts', {
    react: {
      useState: initial => [initial, value => (open = value)],
      useEffect: effect => (cleanup = effect()),
    },
    '@tauri-apps/api/window': {
      getCurrentWindow: () => ({
        listen: async (name, callback) => {
          listeners.set(name, callback)
          return () => listeners.delete(name)
        },
      }),
    },
    '@tauri-apps/api/webviewWindow': { WebviewWindow: { getByLabel: async () => windows.shift() } },
    '@/lib/windowPersistent': { LAUNCHPAD_SHOWN_EVENT: 'shown' },
  })
  useAiWindowOpen()
  await settle()
  assert.equal(open, true)
  const lookup = listeners.get('shown')()
  listeners.get('desktopgo:ai-closed')()
  stale.resolve({ label: 'ai' })
  await lookup
  assert.equal(open, false)
  listeners.get('desktopgo:ai-opened')()
  assert.equal(open, true)
  await listeners.get('shown')()
  assert.equal(open, false)
  cleanup()
  await settle()
  assert.equal(listeners.size, 0)
})

function previewClient(showPreview) {
  const calls = []
  const cleared = []
  const listeners = {}
  const timers = new Map()
  const refs = []
  const effects = []
  let cursor
  let confirmed = null
  const react = {
    useRef: initial => (refs[cursor++] ??= { current: initial }),
    useEffectEvent: fn => fn,
    useEffect: (effect, deps) => {
      const index = cursor++
      const previous = effects[index]
      if (previous && deps.every((dep, i) => dep === previous.deps[i])) return
      previous?.dispose?.()
      effects[index] = { deps, dispose: effect() }
    },
    useState: initial =>
      initial === null ? [confirmed, value => (confirmed = value)] : [initial, () => {}],
  }
  const chat = {
    listen: async (name, callback) => {
      listeners[name] = callback
      return () => {}
    },
    onFocusChanged: async () => () => {},
  }
  const toast = { error: () => calls.push('error') }
  const { useAiLaunchpadPreview } = renderModule(
    './useAiLaunchpadPreview.ts',
    {
      react,
      '@tauri-apps/api/window': { getCurrentWindow: () => chat },
      '@tauri-apps/api/core': {
        invoke: async (command, args) => {
          if (args?.action === 'showPreview') {
            calls.push(args.input.snapshotId)
            return showPreview(args.input)
          }
          if (args?.action === 'clearPreview') cleared.push(args.input.previewKey)
          calls.push(args?.action ?? command)
        },
      },
      '../ui/toast': { useToast: () => toast },
    },
    {
      crypto: globalThis.crypto,
      window: {
        setTimeout: fn => {
          timers.set(fn, fn)
          return fn
        },
        clearTimeout: fn => timers.delete(fn),
      },
    }
  )
  const render = (id, plan) => {
    cursor = 0
    return useAiLaunchpadPreview(id ? 'preview' : 'idle', id, plan, assert.fail, () =>
      calls.push('exit')
    )
  }
  return {
    calls,
    cleared,
    timers,
    render,
    ready: () => listeners['desktopgo:launchpad-ready'](),
    unmount: () => effects.forEach(effect => effect.dispose?.()),
  }
}

test('a new draft opens once after rerender, launchpad busy and a readiness notification', async () => {
  let busy = true
  const client = previewClient(() => (busy ? { busy: true } : { id: 'visible' }))
  client.render('new', { ...draft })
  assert.equal(client.render('new', draft).previewReady, false)
  await settle()
  assert.deepEqual(client.calls, ['new'])
  assert.equal(client.timers.size, 1)
  busy = false
  await client.ready()
  await settle()
  assert.equal(client.timers.size, 0)
  assert.equal(client.render('new', draft).previewReady, true)
  assert.deepEqual(client.calls, ['new', 'new', 'activate_main_window'])
})

test('an obsolete preview cannot refocus or retry after a switch, exit or unmount', async () => {
  let displayedKey
  const client = previewClient(input => {
    if (input.snapshotId !== 'new') return { busy: true }
    displayedKey = input.previewKey
    return { id: 'visible' }
  })
  client.render('old', { ...draft })
  await settle()
  client.render('new', draft)
  await settle()
  assert.deepEqual(client.calls, ['old', 'new', 'activate_main_window'])
  assert.equal(client.render('cancelled', draft).previewReady, false)
  await settle()
  client.render(null, draft)
  await settle()
  assert.equal(client.calls.at(-1), 'clearPreview')
  assert.deepEqual(client.cleared, [displayedKey])
  assert.equal(client.timers.size, 0)
  client.render('closing', draft)
  await settle()
  client.unmount()
  await settle()
  assert.equal(client.timers.size, 0)
  assert.equal(client.calls.at(-1), 'closing')
})

test('invalidated layouts fail immediately and a busy launchpad has a bounded retry window', async () => {
  const invalid = previewClient(() => {
    throw new Error('预览已手动调整')
  })
  invalid.render('invalid', draft)
  await settle()
  assert.deepEqual(invalid.calls, ['invalid', 'exit', 'error'])
  assert.equal(invalid.timers.size, 0)
  const busy = previewClient(() => ({ busy: true }))
  busy.render('waiting', draft)
  await settle()
  for (let attempt = 0; attempt < 10 && busy.timers.size; attempt++) {
    const timer = busy.timers.keys().next().value
    busy.timers.delete(timer)
    timer()
    await settle()
  }
  assert.ok(busy.calls.length > 3)
  assert.deepEqual(busy.calls.slice(-2), ['exit', 'error'])
  assert.equal(busy.timers.size, 0)
})

test('manual launchpad edits survive another run, checkpoints and reopening the saved conversation', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  let payload
  mockIPC((command, args) => {
    if (command === 'set_layout_payload') payload = args.payload
    else return payload
  })
  const initial = beginSessionRun(createAiOrganizeSession(), 'build', false)
  const first = draftSnapshot(draft, initial.runId, 'build')
  const session = initial.update(answer, first)
  const run = beginSessionRun(session, 'adjust', true, first.id)
  const next = draftSnapshot(draft, run.runId, 'adjust')
  const checkpoint = run.update({ status: 'running' }, next)
  const changed = updatePlan(checkpoint, first.id, { ...layout, slots: ['b', 'a'] })
  const finished = run.update(answer, next, undefined, changed.snapshots)
  assert.equal(finished.activeSnapshotId, next.id)
  assert.deepEqual(
    finished.snapshots.map(plan => plan.planNumber),
    [1, 2]
  )
  const plain = beginSessionRun(finished, 'thank you', false)
  const final = plain.update(answer)
  assert.equal(final.activeSnapshotId, next.id)
  await saveAiOrganizeSessions([final])
  const [restored] = await loadAiOrganizeSessions()
  assert.deepEqual(restored.snapshots[0].layout.slots, ['b', 'a'])
  assert.deepEqual(restored.snapshots[1].layout.slots, ['a', 'b'])
  assert.equal(restored.snapshots[1].sourcePreview, undefined)
  let rolling = restored
  for (let i = 0; i < 11; i++) {
    const task = beginSessionRun(rolling, 'again', false)
    rolling = task.update(answer, draftSnapshot(draft, task.runId, 'again'))
  }
  await saveAiOrganizeSessions([rolling])
  const [reopened] = await loadAiOrganizeSessions()
  assert.equal(reopened.snapshots.length, 12)
  assert.equal(reopened.snapshots[0].planNumber, 2)
  assert.equal(reopened.snapshots.at(-1).planNumber, 13)
})

test('older plans cannot overwrite a different icon library, widget set or layout mode', () => {
  const plan = draftSnapshot(draft, 'one', 'build')
  const current = { scope: 'paged', version: 'second', icons: [{ key: 'a' }, { key: 'b' }], layout }
  assert.equal(selectSavedPlan(plan, current).sourcePreview, undefined)
  assert.throws(() => selectSavedPlan(plan, { ...current, scope: 'scroll' }), /布局模式/)
  assert.throws(() => selectSavedPlan(plan, { ...current, icons: [{ key: 'a' }] }), /图标库/)
  assert.throws(
    () => selectSavedPlan(plan, { ...current, icons: [...current.icons, { key: 'c' }] }),
    /图标库/
  )
  const widget = { type: 'widget', id: 'clock', provider: 'time' }
  assert.throws(
    () => selectSavedPlan(plan, { ...current, layout: { items: [...layout.items, widget] } }),
    /组件/
  )
})

test('the version picker stays accessible after exit and a pending switch disables apply', () => {
  const { useAiOrganizeRunState } = renderModule('./useAiOrganizeRunState.ts', {
    react: { useEffect: effect => effect() },
  })
  const snapshots = [{ id: 'one' }, { id: 'two' }]
  const render = (phase, activeId, selecting = false, previewReady = true) => {
    let state
    useAiOrganizeRunState(phase, 1, next => (state = next), {
      snapshots,
      activeId,
      selecting,
      previewReady,
    })
    return state
  }
  assert.equal(render('idle', null).showPlanControls, true)
  assert.equal(render('idle', null).selectedId, 'two')
  assert.equal(render('idle', null).canApply, false)
  assert.equal(render('preview', 'two', true).canApply, false)
  const pending = render('preview', 'two', false, false)
  assert.equal(pending.syncing, true)
  assert.equal(pending.canApply, false)
  const earlier = render('preview', 'one')
  assert.equal(earlier.selectedId, 'one')
  assert.equal(earlier.canApply, true)
})

test('the footer selects by saved plan ID and previews and applies the displayed version', () => {
  const calls = []
  const run = {
    showPlanControls: true,
    canApply: false,
    selectedId: 'later',
    snapshots: [
      { id: 'earlier', planNumber: 4, prompt: 'Older plan' },
      { id: 'later', planNumber: 5, prompt: 'Newer plan' },
    ],
  }
  const panel = {
    showPreview: id => {
      run.selectedId = id
      calls.push(['show', id])
    },
    applyPreview: () => calls.push(['apply', run.selectedId]),
  }
  const { default: AiOrganizeWindow } = renderModule('./AiOrganizeWindow.tsx', {
    react: {
      useEffect: () => {},
      useState: value => [value ?? run, () => {}],
      useRef: () => ({ current: panel }),
    },
    '@/lib/i18n': {
      useI18n: () => {},
      translate: (text, args) => text.replace('{index}', args?.index),
    },
    '@/stores/iconStore': { useIconStore: () => ({}) },
    '../ui/useWindowFrame': { useWindowFrame: () => ({}) },
    '../ui/WindowTitlebar': { WindowTitlebar: 'header' },
    '../ui/button': { Button: 'button' },
    '../ui/select': { Select: 'custom-select' },
    'lucide-react': { History: 'history' },
  })
  const footer = () => AiOrganizeWindow().props.children.at(-1).props.children
  const [picker, initialPreview, initialApply] = footer()
  assert.equal(picker.type, 'custom-select')
  assert.equal(picker.props.value, 'later')
  assert.equal(Boolean(initialPreview.props.disabled), false)
  assert.equal(initialApply.props.disabled, true)
  initialPreview.props.onClick()
  const [latest, old] = picker.props.options
  assert.equal(latest.value, 'later')
  assert.equal(latest.label.props.children[0].props.children[2].props.children, '最新')
  assert.equal(old.label.props.children[0].props.children[1], '第 4 版')
  assert.equal(old.label.props.children[1].props.children, 'Older plan')
  picker.props.onValueChange(old.value)
  run.canApply = true
  const [selected, preview, apply] = footer()
  assert.equal(selected.props.value, 'earlier')
  preview.props.onClick()
  apply.props.onClick()
  assert.deepEqual(calls, [
    ['show', 'later'],
    ['show', 'earlier'],
    ['show', 'earlier'],
    ['apply', 'earlier'],
  ])
})

test('launchpad retries drag sync and flushes the last revision before explicit exit', async () => {
  const callbacks = {}
  const edits = []
  const timers = new Map()
  const main = {
    onFocusChanged: callback => main.listen('focus', callback),
    listen: async (name, callback) => {
      callbacks[name] = callback
      return () => {}
    },
    emitTo: async (_, name, payload) => edits.push({ name, payload }),
  }
  let dragging = false
  let loading = false
  let error
  let output
  let preview
  let tick = 0
  let cursor = 0
  let mounted = false
  const refs = []
  const { useLayoutRequests } = renderModule(
    '../launchpad/useLayoutRequests.ts',
    {
      react: {
        useRef: current => (refs[cursor++] ??= { current }),
        useState: () => [preview, value => (preview = value)],
        useCallback: fn => fn,
        useEffect: effect => {
          if (!mounted) effect()
        },
      },
      'react-dom': { flushSync: fn => fn() },
      '@tauri-apps/api/window': { getCurrentWindow: () => main },
      '@tauri-apps/api/core': {
        invoke: async (_, args) => {
          output = args.output
          error = args.error
        },
      },
      '@/stores/iconStore': {
        useIconStore: { getState: () => ({ loading, fetchIcons: async () => {} }) },
      },
      '../ai/organizeService': {
        organize: (request, env) => env.showPreview({ layout: request.input.layout }),
      },
    },
    {
      document: { querySelector: () => dragging },
      window: {
        setTimeout: fn => {
          timers.set(++tick, fn)
          return tick
        },
        clearTimeout: id => timers.delete(id),
      },
    }
  )
  const render = () => {
    cursor = 0
    const result = useLayoutRequests(
      false,
      () => {},
      () => {}
    )
    mounted = true
    return result
  }
  const request = (action, input = {}) =>
    callbacks['desktopgo:layout-request']({ payload: { action, input, id: 'preview1' } })
  const fireTimer = () => {
    const fn = timers.get(tick)
    timers.delete(tick)
    fn()
  }
  render()
  loading = true
  await request('showPreview', { previewKey: 'key', layout })
  assert.equal(output.busy, true)
  loading = false
  dragging = true
  await request('showPreview', { previewKey: 'key', layout })
  assert.equal(output.busy, true)
  dragging = false
  await request('showPreview', { previewKey: 'key', planNumber: 3, layout })
  assert.equal(output.id, 'preview1')
  const active = render()
  assert.equal(active.preview.planNumber, 3)
  dragging = true
  active.editPreview({ ...layout, slots: ['b', 'a'] })
  fireTimer()
  assert.equal(edits.length, 0)
  dragging = false
  fireTimer()
  assert.equal(edits.at(-1).payload.revision, 1)
  assert.deepEqual(edits.at(-1).payload.layout.slots, ['b', 'a'])
  assert.equal(active.preview.layout, layout, 'hydration seed stays stable')
  await request('previewStatus')
  assert.equal(output.id, 'preview1')
  assert.equal(output.revision, 1)
  await request('showPreview', {
    previewKey: 'other',
    sourcePreview: { id: 'preview1', revision: 0 },
    layout,
  })
  assert.match(error, /手动调整/)
  active.editPreview(layout)
  callbacks.focus({ payload: false })
  assert.equal(edits.at(-1).payload.revision, 2)
  assert.equal(timers.size, 0)
  assert.equal(render().preview.id, 'preview1')
  active.editPreview({ ...layout, slots: ['b', 'a'] })
  active.dismiss()
  assert.equal(edits.at(-2).payload.revision, 3)
  assert.equal(edits.at(-1).name, 'desktopgo:dismiss-preview')
  assert.equal(timers.size, 0)
  await request('previewStatus')
  assert.equal(output.id, null)
  assert.equal(output.closedKey, 'key')
  await request('showPreview', { previewKey: 'key', layout })
  assert.match(error, /已取消/)
})
