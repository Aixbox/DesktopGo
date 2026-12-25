import test from 'node:test'
import assert from 'node:assert/strict'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { F1 } from '../contracts/tests/fixtures'
import { createPlanCoordinator } from '../plans/index'
import { planSettings } from '../settings/index'
import { createPlanEffectAuthority } from './authority'
import { createSettingsEffects, observeSettings, shortcuts } from './index'
import { desktopEffectsPort, openEffectSettings } from './desktop'

const ok = value => ({ ok: true, value })
const version = { baseline: F1.first.plan.context.baseline, revision: 1 }
function setup(t) {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  const calls = []
  const state = {
    pair: [
      { saved: 'control+Space', active: 'control+Space' },
      { saved: 'alt+Space', active: 'alt+Space' },
    ],
    fileDialogSearchEnabled: false,
    windowPersistent: true,
    desktopTileEnabled: false,
    launchOnStartup: true,
    windowMode: 'medium',
  }
  const saved = { ...state }
  mockIPC((cmd, a) => {
    calls.push(cmd)
    switch (cmd) {
      case 'plugin:store|load':
        return 1
      case 'plugin:store|get':
        return [saved[a.key], true]
      case 'plugin:store|set':
        saved[a.key] = a.value
        return
      case 'plugin:store|save':
      case 'plugin:event|emit':
      case 'create_settings_window':
      case 'activate_settings_window':
        return
      case 'get_shortcut_pair':
        return structuredClone(state.pair)
      case 'replace_shortcut_pair':
        assert.deepEqual(a.expected, state.pair)
        state.pair = structuredClone(a.next)
        return
      case 'is_file_dialog_search_supported':
        return true
      case 'get_file_dialog_search_enabled':
        return state.fileDialogSearchEnabled
      case 'set_file_dialog_search_enabled':
        state.fileDialogSearchEnabled = a.enabled
        return a.enabled
      case 'get_launch_on_startup_enabled':
        return state.launchOnStartup
      case 'update_launch_on_startup_enabled':
        state.launchOnStartup = saved.launchOnStartup = a.enabled
        return a.enabled
      case 'get_window_persistent_enabled':
        return state.windowPersistent
      case 'sync_window_persistent_state':
        state.windowPersistent = a.enabled
        return a.enabled
      case 'get_live_window_mode':
        return state.windowMode
      case 'set_window_mode':
        state.windowMode = a.mode
        return
      case 'get_desktop_tile_enabled':
        return a.onResult.onmessage({ Ok: state.desktopTileEnabled })
      case 'set_desktop_tile_enabled':
        state.desktopTileEnabled = saved.desktopTileEnabled = a.enabled
        return a.onResult.onmessage({ Ok: a.enabled })
      default:
        throw Error(cmd)
    }
  })
  const port = desktopEffectsPort({
    async effective() {
      return null
    },
    async refresh() {
      calls.push('refresh')
    },
  })
  return { port, state, saved, calls }
}

test('W04 + W02 + W05 P0-08: both confirmations consumed before a single compare-and-replace; undo via receipts', async t => {
  const { port, state, calls } = setup(t)
  const before = structuredClone(state.pair)
  const snapshot = await observeSettings(port, shortcuts, version)
  const draft = planSettings(snapshot, [
    { op: 'set', key: 'launchpadShortcut', value: 'Alt+Space' },
    { op: 'set', key: 'searchShortcut', value: 'Ctrl+Space' },
  ]).value
  const context = structuredClone(F1.first.plan.context)
  context.scope.allowedIds.push(...shortcuts)
  const request = {
    context,
    signal: new AbortController().signal,
    callId: 'apply',
    confirmation: null,
  }
  const bridge = createPlanEffectAuthority({
    now: () => 10,
    current: () =>
      ok({
        callerId: context.callerId,
        version: context.authorizationVersion,
        scope: context.scope,
        expiresAt: 20,
      }),
    consume: check => {
      calls.push(`approve:${check.args.diff.key}`)
      return ok(null)
    },
  })
  const effects = createSettingsEffects(port, bridge.effects, draft.draft.diffs)
  let journal = { version: 1, revision: 0, records: [] }
  const storage = {
    read: async () => structuredClone(journal),
    write: async next => {
      journal = structuredClone(next)
    },
  }
  const plans = createPlanCoordinator(
    {
      authority: bridge.authority,
      settings: effects.executor,
      resolve: async (_, d) =>
        ok({
          capability: { id: 'settings.apply', version: 1, risk: d.risk, recoverable: true },
          targetIds: [d.key],
        }),
    },
    { storage }
  )
  const created = await plans.create(context, {
    changes: draft.draft.diffs,
    atomicGroups: draft.atomicGroups,
    separateConfirmations: draft.separateConfirmations,
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  const plan = created.value
  assert.equal(
    (await plans.confirm(plan, request, plan.confirmations.slice(0, 1))).reason,
    'confirmation-required'
  )
  assert.ok(!calls.includes('replace_shortcut_pair'))
  const applied = await plans.confirm(plan, request, plan.confirmations)
  assert.equal(applied.value?.state, 'applied', JSON.stringify(applied))
  assert.deepEqual(
    calls.filter(s => s.startsWith('approve:') || s === 'replace_shortcut_pair'),
    ['approve:launchpadShortcut', 'approve:searchShortcut', 'replace_shortcut_pair']
  )
  const undo = await plans.confirm(plan, { ...request, callId: 'undo' }, plan.confirmations, 'undo')
  assert.equal(undo.ok, true, JSON.stringify(undo))
  assert.deepEqual(state.pair, before)
  assert.equal(calls.filter(c => c === 'replace_shortcut_pair').length, 2)
  await openEffectSettings()
  assert.deepEqual(calls.slice(-2), ['create_settings_window', 'activate_settings_window'])
})

test('isolated Tauri adapter: no migration or writes while reading; native service readback is distinct from preferences', async t => {
  const { port, state, calls, saved } = setup(t)
  const keys = [
    'launchOnStartup',
    'desktopTileEnabled',
    'windowMode',
    'windowPersistent',
    'fileDialogSearchEnabled',
  ]
  const snapshot = await observeSettings(port, keys, version)
  assert.deepEqual(snapshot.unavailable, [])
  assert.ok(
    calls.every(
      c =>
        c.startsWith('get_') ||
        c.startsWith('is_') ||
        ['plugin:store|load', 'plugin:store|get'].includes(c)
    )
  )
  for (const key of keys) {
    const before = (await port.read([key]))[key]
    const next = key === 'windowMode' ? 'large' : !state[key]
    await port.write([{ key, before, after: { saved: next, effective: next } }], () => {}, false)
    assert.equal(state[key], next)
    assert.equal(saved[key], next)
    assert.equal((await port.read([key]))[key].effective, next)
  }
  state.fileDialogSearchEnabled = null
  assert.equal(
    (await port.read(['fileDialogSearchEnabled'])).fileDialogSearchEnabled.effective,
    null
  )
  assert.equal(calls.filter(c => c === 'refresh').length, keys.length)
  state.windowMode = 'closed'
  const closed = await observeSettings(port, ['windowMode'], version)
  assert.deepEqual(closed.restartRequired, ['windowMode'])
  assert.deepEqual(closed.unavailable, [])
  assert.equal(closed.effective.windowMode, undefined)
  state.windowMode = null
  assert.deepEqual((await observeSettings(port, ['windowMode'], version)).unavailable, [
    'windowMode',
  ])
})
