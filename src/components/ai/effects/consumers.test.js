import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { setTimeout as wait } from 'node:timers/promises'
import {
  applyAppearance,
  currentAppearance,
  installAppearance,
  getSavedAppearance,
} from '../../../lib/appearance'
import { syncDocumentLanguage } from '../../../lib/i18n/language'
import { createDesktopSettingsHost } from './wallpaperHost'
import { renderModule } from '../renderAiTestModule.js'
import { extendMainConsumers } from './main'
import { mountPolicies, publishEntries } from './policies'
import { createSettingsEffects, wallpaper } from './index'
import { planSettings, settingDefaults, publicValue } from '../settings/index'
import { editing, notifySettings, subscribeAppearance, subscribeSettings } from './sync'
import * as iconView from './iconView'
import { peekSetting } from '../../../lib/settingsStore'

const original = { source: 'commons:File:private title.jpg', image: 'data:image/webp;base64,QUJD' }
const choice = { source: 'custom', image: 'data:image/webp;base64,REVG', accentColor: '#abcdef' }
const set = (key, value) => ({ op: 'set', key, value })
function setup(t) {
  const css = new Map()
  globalThis.document = {
    querySelector: () => null,
    documentElement: {
      dataset: {},
      classList: { contains: () => false },
      style: {
        setProperty: (k, v) => css.set(k, v),
        getPropertyValue: k => css.get(k) ?? '',
        removeProperty: k => css.delete(k),
      },
    },
  }
  globalThis.window = { crypto: globalThis.crypto }
  const saved = {
    ...settingDefaults,
    launchpadBackgroundImage: original.image,
    launchpadBackgroundSource: original.source,
    themeAccentColor: '#abcdef',
    hideOnIconDragOut: false,
    autoExtractThemeColor: false,
  }
  const calls = [],
    writes = []
  const flags = { preview: false, readOnly: false, fail: null, drag: false }
  const owner = mountPolicies()
  owner.accept('launchpadOpenFocusTarget', saved.launchpadOpenFocusTarget)
  owner.accept('autoExtractThemeColor', saved.autoExtractThemeColor)
  let release = publishEntries({ ...saved })
  function render() {
    installAppearance({
      backgroundImage: saved.launchpadBackgroundImage,
      backgroundSource: saved.launchpadBackgroundSource,
      backgroundBlur: saved.launchpadBackgroundBlur,
      backgroundOverlay: saved.launchpadBackgroundOverlay,
      accentColor: saved.themeAccentColor,
      labelTone: saved.launchpadLabelTone,
      selectedForegroundTone: saved.selectedForegroundTone,
      folderMaterial: saved.folderMaterial,
    })
  }
  render()
  syncDocumentLanguage('zh')
  mockIPC((cmd, args) => {
    calls.push(cmd)
    switch (cmd) {
      case 'plugin:store|load':
        return 1
      case 'plugin:store|get':
        return [saved[args.key], true]
      case 'plugin:store|set': {
        if (flags.readOnly) throw Error('unexpected write')
        if (flags.fail === args.key) throw Error('failed')
        writes.push(args.key)
        saved[args.key] = args.value
        flags.afterWrite?.(args.key)
        if (flags.revokeOn === args.key) grant.authorized = []
        if (['autoExtractThemeColor', 'launchpadOpenFocusTarget'].includes(args.key))
          owner.accept(args.key, args.value)
        if (['showHiddenIconsEntry', 'drawerModeEnabled'].includes(args.key)) {
          release()
          release = publishEntries({ ...saved })
        }
        if (args.key === 'hideOnIconDragOut') flags.drag = args.value
        return
      }
      case 'plugin:store|save':
        return
      case 'get_drag_out_hide_policy':
        return flags.drag
      case 'plugin:event|emit':
        if (args.payload?.language) syncDocumentLanguage(args.payload.language)
        return
      case 'load_background_original':
        return null
      default:
        throw Error(`unexpected ${cmd}`)
    }
  })
  const grant = {
    scopeId: 'caller:1',
    baseline: 'v1',
    revision: 1,
    authorized: [choice],
    allowOriginal: false,
  }
  const base = {
    effective: async key => (key === 'iconSize' ? 'medium' : undefined),
    refresh: async () => {},
  }
  const main = extendMainConsumers(base, () => !flags.preview)
  const host = createDesktopSettingsHost(
    { ...main, effective: async key => publicValue(key, await main.effective(key)) },
    { ...grant, current: () => grant }
  )
  const request = {
    context: {
      mode: 'collaborate',
      source: 'chat',
      scope: { allowedIds: Object.keys(saved), operations: ['settings.apply'], protectedIds: [] },
    },
    signal: new AbortController().signal,
    confirmation: { planId: 'p', revision: 1 },
  }
  const authority = {
    current: d => ({
      ok: true,
      value: { ...request.confirmation, diffIds: [d.id], targetIds: [d.key], risk: d.risk },
    }),
  }
  const bind = draft => {
    const effects = createSettingsEffects(host.port, authority, draft.diffs)
    return {
      check: () => effects.check(draft.diffs[0]),
      apply: () => effects.executor.apply(draft.diffs, request),
      undo: async result => {
        for (const item of result.value.slice().reverse()) {
          const restored = await effects.executor.compensate(item.compensationRef, request)
          assert.equal(restored.value?.state, 'restored', JSON.stringify(restored))
        }
      },
    }
  }
  t.after(() => {
    release()
    owner.dispose()
    host.dispose()
    clearMocks()
    delete globalThis.window
    delete globalThis.document
  })
  return { host, grant, flags, saved, css, writes, main, render, bind, calls, owner }
}

test('W04/W05/W10: one scoped wallpaper preview and write resolver, linked rollback retains original handle without regrant', async t => {
  const h = setup(t)
  const keys = [...wallpaper, 'autoExtractThemeColor', 'themeAccentColor']
  const before = await h.host.observe(keys)
  assert.deepEqual(before.saved, before.effective)
  const draft = planSettings(before, [
    set(wallpaper[0], { resourceId: before.wallpapers[0].resourceId }),
  ]).value.draft
  assert.doesNotMatch(JSON.stringify([draft, before]), /render:|private title|data:image|\.jpg/)
  assert.equal(h.host.image(draft), choice.image)
  const base = await getSavedAppearance()
  applyAppearance({ ...base, backgroundImage: h.host.image(draft) })
  assert.equal(currentAppearance().backgroundImage, original.image)
  applyAppearance(base)
  assert.deepEqual((await h.host.observe(keys)).effective, before.effective)
  assert.throws(() => h.host.image({ ...draft, baseline: 'v2' }))
  assert.throws(() =>
    h.host.image({ ...draft, target: { ...draft.target, launchpadBackgroundSource: 'pexels:23' } })
  )
  const session = h.bind(draft)
  assert.equal((await session.check()).ok, true)
  assert.deepEqual(h.writes, [])
  assert.ok(h.calls.every(c => ['plugin:store|get', 'plugin:store|load'].includes(c)))
  const result = await session.apply()
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(h.writes, wallpaper)
  assert.equal(currentAppearance().backgroundImage, choice.image)
  assert.throws(() => h.host.image({ ...draft, target: before.saved }))
  await session.undo(result)
  assert.deepEqual((await h.host.observe(keys)).saved, before.saved)
  assert.equal(currentAppearance().backgroundImage, original.image)
  assert.deepEqual(h.writes, [...wallpaper, ...wallpaper])
  assert.equal(h.calls.includes('save_background_original'), false)
})

for (const issue of ['revoked', 'version', 'caller', 'partial'])
  test(`wallpaper ${issue}: no stale preview or unapproved write`, async t => {
    const h = setup(t)
    const before = await h.host.observe([...wallpaper, 'autoExtractThemeColor'])
    const draft = planSettings(before, [set(wallpaper[1], 'custom')]).value.draft
    const session = h.bind(draft)
    if (issue === 'partial') h.flags.fail = wallpaper[1]
    else {
      if (issue === 'revoked') h.grant.authorized = []
      if (issue === 'version') h.grant.revision++
      if (issue === 'caller') h.grant.scopeId = 'other'
      assert.throws(() => h.host.image(draft))
      assert.equal((await session.check()).ok, false)
    }
    assert.equal((await session.apply()).ok, false)
    assert.equal(h.saved.launchpadBackgroundImage, original.image)
    assert.equal(h.saved.launchpadBackgroundSource, original.source)
    assert.deepEqual(h.writes, issue === 'partial' ? [wallpaper[0], wallpaper[0]] : [])
  })

test('revocation between linked wallpaper writes cancels the second field and restores the first', async t => {
  const h = setup(t)
  const snapshot = await h.host.observe([...wallpaper, 'autoExtractThemeColor'])
  const draft = planSettings(snapshot, [set(wallpaper[1], 'custom')]).value.draft
  h.flags.revokeOn = wallpaper[0]
  assert.equal((await h.bind(draft).apply()).ok, false)
  assert.deepEqual(h.writes, [wallpaper[0], wallpaper[0]])
  assert.equal(h.saved.launchpadBackgroundImage, original.image)
  assert.equal(h.saved.launchpadBackgroundSource, original.source)
})

test('automatic accent consumes the mounted policy and rolls back with the wallpaper', async t => {
  const h = setup(t)
  h.grant.authorized = [{ ...choice, accentColor: '#113355' }]
  const keys = [...wallpaper, 'autoExtractThemeColor', 'themeAccentColor']
  h.saved.autoExtractThemeColor = true
  assert.equal(
    planSettings(await h.host.observe(keys), [set(wallpaper[1], 'custom')]).reason,
    'unavailable'
  )
  h.owner.accept('autoExtractThemeColor', true)
  const snapshot = await h.host.observe(keys)
  const draft = planSettings(snapshot, [set(wallpaper[1], 'custom')]).value.draft
  assert.equal(draft.target.themeAccentColor, '#113355')
  const session = h.bind(draft)
  const result = await session.apply()
  assert.equal(currentAppearance().accentColor, '#113355')
  await session.undo(result)
  assert.equal(currentAppearance().accentColor, snapshot.saved.themeAccentColor)
  assert.equal(currentAppearance().backgroundImage, original.image)
})

test('built-in wallpaper reset is local; missing wallpaper or accent makes dependent settings unavailable', async t => {
  const h = setup(t)
  const snapshot = await h.host.observe([...wallpaper, 'autoExtractThemeColor'])
  const draft = planSettings(snapshot, [{ op: 'reset', key: wallpaper[0] }]).value.draft
  assert.match(h.host.image(draft), /^\/wallpapers\//)
  const session = h.bind(draft)
  const applied = await session.apply()
  assert.equal(applied.ok, true)
  await session.undo(applied)
  h.saved.launchpadBackgroundImage = ''
  h.saved.launchpadBackgroundSource = ''
  h.saved.themeAccentColor = ''
  h.render()
  const inactive = [
    'launchpadBackgroundOverlay',
    'launchpadBackgroundBlur',
    'selectedForegroundTone',
  ]
  assert.deepEqual((await h.host.observe(inactive)).unavailable, inactive)
})

test('no local original read without a live grant; no writes or migration when unavailable', async t => {
  const h = setup(t)
  assert.equal(await h.host.requestOriginal(), false)
  assert.deepEqual(h.calls, [])
  h.grant.allowOriginal = true
  assert.equal(await h.host.requestOriginal(), false)
  assert.deepEqual(h.calls, ['load_background_original'])
})

test('live DOM, hook, language, focus and native drag policy are independently read back and reversible', async t => {
  const h = setup(t)
  const target = {
    drawerModeEnabled: false,
    showHiddenIconsEntry: true,
    language: 'en',
    launchpadOpenFocusTarget: 'search',
    hideOnIconDragOut: true,
    autoExtractThemeColor: true,
    folderMaterial: 'coloros',
    launchpadBackgroundBlur: 34,
    launchpadBackgroundOverlay: 49,
    selectedForegroundTone: 'black',
    launchpadLabelTone: 'black',
    themeAccentColor: '#221144',
  }
  for (const [key, value] of Object.entries(target)) {
    const keys = [key, 'autoExtractThemeColor']
    const snapshot = await h.host.observe(keys)
    assert.deepEqual(snapshot.unavailable, [], key)
    const planned = planSettings(snapshot, [set(key, value)])
    assert.ok(planned.ok, key)
    const draft = planned.value.draft
    assert.equal(draft.diffs.length, 1, key)
    const session = h.bind(draft)
    const result = await session.apply()
    assert.equal(result.ok, true, key + JSON.stringify(result))
    assert.equal((await h.host.observe(keys)).effective[key], value, key)
    await session.undo(result)
    assert.deepEqual((await h.host.observe(keys)).effective, snapshot.effective)
  }
  assert.equal(h.writes.length, 2 * Object.keys(target).length)
})

test('unknown and in-progress consumers fail before persistence; DOM mismatch is not a saved-value acknowledgement', async t => {
  const h = setup(t)
  const key = 'launchpadBackgroundBlur'
  const snapshot = await h.host.observe([key])
  const draft = planSettings(snapshot, [set(key, 50)]).value.draft
  h.css.set('--launchpad-background-blur', '999px')
  assert.equal((await h.bind(draft).apply()).reason, 'unavailable')
  h.flags.preview = true
  const pending = await h.host.observe([key, 'iconManagerViewMode'])
  assert.deepEqual(pending.unavailable, [key, 'iconManagerViewMode'])
  h.flags.preview = false
  h.flags.drag = null
  assert.deepEqual((await h.host.observe(['hideOnIconDragOut'])).unavailable, ['hideOnIconDragOut'])
  assert.deepEqual(h.writes, [])
})

// Drive the actual hook with asynchronous React-like layout commits. The channel
// must observe a rendered value, not the state setter or the preference cache.
async function mountManager(t) {
  let selected = 'list',
    blocked = false,
    disposed = false,
    cleanup,
    pending
  const live = { current: undefined }
  const commits = [selected]
  function setMode(next) {
    clearTimeout(pending)
    pending = setTimeout(() => {
      if (disposed) return
      selected = next
      render()
      commits.push(selected)
    }, 35)
  }
  const react = {
    useRef(initial) {
      live.current ??= initial
      return live
    },
    useLayoutEffect(effect, deps) {
      if (deps[0] !== setMode) effect()
      else cleanup ??= effect()
    },
  }
  const { useIconViewMode } = renderModule('./effects/useIconViewMode.ts', {
    react,
    '../../../lib/settingsStore': { peekSetting, setSetting: () => assert.fail('reverse save') },
    './iconView': iconView,
    './sync': { editing },
  })
  function render() {
    return useIconViewMode(selected, setMode, blocked)
  }
  function close() {
    disposed = true
    clearTimeout(pending)
    cleanup()
  }
  t.after(close)
  render()
  await wait(85)
  return {
    commits,
    close,
    block(value) {
      blocked = value
      render()
    },
  }
}

test('Icon Manager observes and acknowledges only committed list/grid changes, including undo, without a main responder or a write loop', async t => {
  const h = setup(t),
    key = 'iconManagerViewMode'
  h.flags.preview = true
  const panel = await mountManager(t)
  const traffic = []
  const spy = new BroadcastChannel('desktopgo.settings.icon-manager-view.v1')
  spy.onmessage = ({ data }) => traffic.push(data)
  t.after(() => spy.close())
  h.saved[key] = 'grid'
  const stale = await h.host.observe([key])
  assert.equal(stale.saved[key], 'grid')
  assert.equal(stale.effective[key], 'list')
  h.saved[key] = 'list'
  const snapshot = await h.host.observe([key])
  const session = h.bind(planSettings(snapshot, [set(key, 'grid')]).value.draft)
  assert.deepEqual(h.writes, [])
  const applied = await session.apply()
  assert.equal(applied.ok, true, JSON.stringify(applied))
  assert.deepEqual(panel.commits, ['list', 'grid'])
  await session.undo(applied)
  await wait(100)
  assert.deepEqual(panel.commits, ['list', 'grid', 'list'])
  assert.deepEqual(h.writes, [key, key])
  assert.equal(traffic.filter(m => m.op === 'refresh').length, 2)
  assert.ok(
    traffic.every(m =>
      Object.keys(m).every(k => ['request', 'response', 'mode', 'instance', 'op'].includes(k))
    )
  )
  assert.equal(h.calls.includes('plugin:event|emit'), false)
})

test('Icon Manager requires a mounted non-editing panel and invalidates an approval on remount', async t => {
  const h = setup(t),
    key = 'iconManagerViewMode'
  const missing = await h.host.observe([key])
  assert.deepEqual(missing.unavailable, [key])
  assert.equal(planSettings(missing, [set(key, 'grid')]).reason, 'unavailable')
  const panel = await mountManager(t)
  const snapshot = await h.host.observe([key])
  const session = h.bind(planSettings(snapshot, [set(key, 'grid')]).value.draft)
  panel.block(true)
  assert.equal((await session.apply()).reason, 'unavailable')
  panel.block(false)
  document.activeElement = { matches: () => true }
  assert.equal((await session.check()).reason, 'unavailable')
  delete document.activeElement
  panel.close()
  await mountManager(t)
  assert.equal((await session.apply()).reason, 'unavailable')
  assert.deepEqual(h.writes, [])
})

test('a panel starting an edit during IPC rejects refresh and restores only the just-written preference', async t => {
  const h = setup(t),
    key = 'iconManagerViewMode'
  const panel = await mountManager(t)
  const snapshot = await h.host.observe([key])
  h.flags.afterWrite = () => panel.block(true)
  const session = h.bind(planSettings(snapshot, [set(key, 'grid')]).value.draft)
  const result = await session.apply()
  assert.equal(result.ok, false)
  assert.equal(h.saved[key], 'list')
  assert.deepEqual(panel.commits, ['list'])
  assert.deepEqual(h.writes, [key, key])
})

test('committed theme invalidation updates both selection and document; busy editors defer and undo reads the latest value', async t => {
  const h = setup(t)
  const editor = { current: { ...currentAppearance(), themeMode: 'light' } }
  const changes = []
  const classes = new Set()
  document.documentElement.classList = { add: k => classes.add(k), remove: k => classes.delete(k) }
  window.matchMedia = () => ({ matches: true })
  const { applyTheme } = renderModule('../../lib/theme.ts', {}, { window, document })
  let busy = false
  t.after(
    subscribeAppearance(
      editor,
      next => changes.push(next.themeMode),
      () => assert.fail('unannounced'),
      () => busy,
      applyTheme
    )
  )
  const invalidate = mode => {
    h.saved.themeMode = mode
    notifySettings(['themeMode'])
  }
  invalidate('dark')
  await wait(240)
  assert.equal(editor.current.themeMode, 'dark')
  assert.equal(classes.has('dark'), true)
  busy = true
  invalidate('system')
  await wait(150)
  assert.deepEqual(changes, ['dark'])
  invalidate('light')
  busy = false
  await wait(240)
  assert.equal(classes.has('dark'), false)
  invalidate('system')
  await wait(240)
  assert.equal(editor.current.themeMode, 'system')
  assert.equal(classes.has('dark'), true)
  assert.deepEqual(changes, ['dark', 'light', 'system'])
  assert.deepEqual(h.writes, [])
  assert.ok(h.calls.every(c => ['plugin:store|get', 'plugin:store|load'].includes(c)))
})

test('open appearance editor only synchronizes announced fields after the draft is no longer busy', async t => {
  const h = setup(t)
  const editor = { current: { ...currentAppearance(), themeMode: 'light' } }
  const local = editor.current
  const changes = []
  let busy = true
  const stop = subscribeAppearance(
    editor,
    value => changes.push(value),
    () => assert.fail('unannounced preference'),
    () => busy
  )
  t.after(stop)
  h.saved.folderMaterial = 'coloros'
  h.saved.themeAccentColor = '#112233'
  notifySettings(['folderMaterial', 'windowMode'])
  await wait(110)
  assert.equal(editor.current, local)
  busy = false
  await wait(180)
  assert.deepEqual(changes, [{ ...local, folderMaterial: 'coloros' }])
  assert.deepEqual(h.writes, [])
  assert.ok(h.calls.every(c => ['plugin:store|get', 'plugin:store|load'].includes(c)))
})

test('one-way settings invalidation coalesces duplicate keys and waits for pending input', async t => {
  let busy = true
  const seen = []
  const stop = subscribeSettings(
    ['language'],
    async keys => {
      seen.push(keys)
    },
    () => busy
  )
  t.after(stop)
  notifySettings(['language', 'language', 'launchpadBackgroundImage'])
  notifySettings(['language'])
  await wait(120)
  assert.deepEqual(seen, [])
  busy = false
  await wait(200)
  assert.deepEqual(seen, [['language']])
})
