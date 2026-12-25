import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { createCapabilityRegistry, success, refuse } from '../contracts/index.ts'
import { registerHooks } from 'node:module'
registerHooks({
  resolve(name, context, next) {
    if (name === '@/lib/i18n')
      return { url: 'data:text/javascript,export const translate=s=>s', shortCircuit: true }
    return next(name, context)
  },
})
const { registerSearchCapabilities } = await import('../product/search/register.ts')
const { DEFAULT_SEARCH_SETTINGS } = await import('../../../lib/search/settings.ts')
import { settingDefaults } from '../settings/catalog.ts'
import {
  LAYOUT_KEY,
  SCROLL_LAYOUT_KEY,
  readLayoutStrict,
} from '../../icon-grid/services/layoutStore.ts'
import { setLayoutHistoryPaused } from '../../layout-library/layoutLibrary.ts'
const {
  createScenarioService,
  registerScenarioCapabilities,
  scenarioPreference,
  scenarioImpacts,
  scenarioCoverage,
  compareScenarios,
  scenarioMessages,
} = await import('./index.ts')
const layout = (ids = ['a', 'b']) => ({
  version: 9,
  items: ids.map(key => ({ type: 'icon', key })),
  slots: [...ids, null, null],
  dockKeys: [],
  geometryKey: 'medium:medium:true',
  columns: 2,
  pageSize: 4,
})
function fixture(t) {
  globalThis.window = {}
  setLayoutHistoryPaused(true)
  t.after(() => {
    clearMocks()
    delete globalThis.window
    setLayoutHistoryPaused(false)
  })
  const db = new Map([
    [LAYOUT_KEY, JSON.stringify(layout())],
    [SCROLL_LAYOUT_KEY, JSON.stringify(layout(['b', 'a']))],
  ])
  const writes = [],
    fail = {}
  mockIPC((cmd, { key, payload, expectedRevision }) => {
    if (cmd === 'get_layout_payload') return db.get(key) ?? null
    assert.equal(cmd, 'set_layout_payload')
    assert.equal(JSON.parse(db.get(key) ?? '{}').revision ?? 0, expectedRevision)
    if (fail.layout && key === LAYOUT_KEY) throw Error('layout failed')
    db.set(key, payload)
  })
  const context = {
    source: 'scene',
    callerId: 'user',
    taskId: 'task',
    sessionId: 'session',
    mode: 'collaborate',
    layoutMode: 'paged',
    selectedIds: [],
    locked: false,
    containerId: null,
    authorizationVersion: 1,
    baseline: 'base',
    scope: {
      allowedIds: [
        'scenes',
        'library:paged',
        'a',
        'b',
        'lost',
        'new',
        'scene.rule.grouping',
        'scene.rule.dock',
        'search.matchCase',
        'themeMode',
        'windowMode',
        'launchpadGridViewMode',
        'themeAccentColor',
      ],
      protectedIds: [],
      operations: [
        'scene.save',
        'scene.list',
        'scene.copy',
        'scene.compare',
        'scene.preview',
        'scene.rules',
        'scene.layout',
        'settings.apply',
        'search.save',
      ],
    },
  }
  const authority = {
    now: () => 1,
    current: () => success({ callerId: 'user', version: 1, expiresAt: 10, scope: context.scope }),
    consume: check => {
      fail.afterApproval?.()
      return fail.deny || !check.confirmation ? refuse('denied') : success(null)
    },
  }
  const registry = createCapabilityRegistry(authority)
  const search = { ...DEFAULT_SEARCH_SETTINGS, matchCase: true }
  const port = registerSearchCapabilities(
    registry,
    { authority, show: () => {}, visible: () => false },
    {
      preferences: async () => ({ settings: { ...search }, expected: key => search[key] }),
      commit: async changes => {
        if (fail.search) throw 'conflict'
        for (const { key, expected, value } of changes) {
          assert.equal(search[key], expected)
          search[key] = value
          writes.push(key)
        }
      },
    }
  )
  const saved = {
    ...settingDefaults,
    themeMode: 'dark',
    windowMode: 'large',
    launchpadShortcut: 'DO_NOT_COPY',
    moveDroppedFiles: true,
    apiKey: 'DO_NOT_COPY',
  }
  const policy = { revision: 1, entries: [], hasLegacyRules: false, deleted: [], undoTopic: null }
  const snapshot = {
    policy,
    settings: { baseline: 'base', revision: 1, saved, effective: saved },
    search,
    library: {
      mode: 'paged',
      baseline: 'base',
      current: layout(['b', 'a']),
      icons: ['a', 'b'].map(id => ({ id, name: id, item_type: 'app' })),
    },
  }
  const host = {
    authority,
    read: () => snapshot,
    policy: async () => policy,
    current: () => !fail.stale,
    search: port,
    measure: async () => ({
      columns: 2,
      rows: 2,
      width: 300,
      height: 300,
      geometryKey: 'medium:medium:true',
    }),
    effects: {
      read: async fields =>
        Object.fromEntries(fields.map(k => [k, { saved: saved[k], effective: saved[k] }])),
      write: async (changes, guard, restoring) => {
        guard()
        if (restoring && fail.restore) throw Error('restore failed')
        for (const { key, before, after } of changes) {
          assert.equal(saved[key], before.saved)
          saved[key] = after.saved
          writes.push(key)
        }
      },
    },
  }
  const open = () => createScenarioService(host)
  const service = open()
  const selection = {
    layout: false,
    settings: ['themeMode', 'windowMode'],
    search: ['matchCase'],
    rules: { grouping: 'sidebar' },
  }
  const add = async (sel = selection) => {
    const result = await service.save(context, 0, 'Work', sel)
    assert.ok(result.ok, JSON.stringify(result))
    await service.read()
    context.scope.allowedIds.push(result.value.id)
    saved.themeMode = 'light'
    saved.windowMode = 'medium'
    search.matchCase = false
    snapshot.library.current = await readLayoutStrict('paged')
    return result.value
  }
  const request = {
    context,
    callId: 'once',
    signal: new AbortController().signal,
    confirmation: null,
  }
  const preview = async scene => {
    const result = await service.preview(context, scene.id)
    assert.ok(result.ok, JSON.stringify(result))
    return result.value
  }
  return {
    context,
    saved,
    search,
    service,
    open,
    request,
    registry,
    selection,
    add,
    preview,
    snapshot,
    db,
    writes,
    fail,
    policy,
  }
}
test('PRO-01 scene.save scene.copy scene.list scene.compare scene.preview: named CAS snapshots and limited registry output', async t => {
  const h = fixture(t),
    scene = await h.add()
  const { service, context } = h
  assert.equal((await service.save(context, 0, 'Copy', scene.id)).reason, 'conflict')
  const copy = await service.save(context, 1, 'Play', scene.id)
  assert.ok(copy.ok)
  context.scope.allowedIds.push(copy.value.id)
  assert.deepEqual(compareScenarios(scene, copy.value), [])
  assert.notEqual(scene.id, copy.value.id)
  assert.doesNotMatch(
    JSON.stringify(await h.open().read()),
    /DO_NOT_COPY|moveDroppedFiles|apiKey|launchpadShortcut/
  )
  const dispose = registerScenarioCapabilities(
    h.registry,
    service,
    await service.read(),
    () => true
  )
  const run = (id, args) => h.registry.execute({ id, version: 1, args }, h.request)
  assert.equal((await run('scene.list', { limit: 1 })).value.more, true)
  assert.deepEqual(
    (await run('scene.compare', { left: scene.id, right: copy.value.id })).value.changes,
    []
  )
  assert.equal((await run('scene.save', { name: 'Home' })).value.pending, true)
  assert.equal((await run('scene.copy', { name: 'Home', copy: scene.id })).value.pending, true)
  const result = await run('scene.preview', { id: scene.id })
  assert.ok(result.value.ref)
  assert.doesNotMatch(JSON.stringify(result), /themeMode|callerId|sidebar/)
  assert.equal((await run('scene.preview', { id: scene.id, approved: true })).reason, 'invalid')
  assert.equal((await service.read()).scenarios.length, 2)
  assert.deepEqual(h.writes, [])
  for (const item of scenarioCoverage) assert.ok(h.registry.list().some(c => c.id === item.key))
  assert.deepEqual(Object.keys(scenarioMessages.zh), Object.keys(scenarioMessages.en))
  dispose()
})
test('PRO-01 coordinated W04/W05, search and rules require separate confirmations, no repeat, restart undo preserves unrelated settings', async t => {
  const h = fixture(t),
    scene = await h.add(),
    { plan } = await h.preview(scene)
  assert.equal(plan.diffs.length, 4)
  const partial = plan.confirmations.filter(c => c.risk !== 'L3')
  assert.equal((await h.service.confirm(plan, h.request, partial)).reason, 'confirmation-required')
  assert.deepEqual(h.writes, [])
  const result = await h.service.confirm(plan, h.request, plan.confirmations)
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal(h.saved.themeMode, 'dark')
  assert.equal(h.search.matchCase, true)
  assert.equal(h.saved.windowMode, 'large')
  const { rules } = await h.service.read()
  assert.equal(scenarioPreference(h.policy, rules, 'grouping').choice, 'sidebar')
  assert.equal((await h.preview(scene)).plan, null)
  assert.ok((await h.service.confirm(plan, h.request, plan.confirmations)).ok)
  assert.equal(h.writes.length, 3)
  h.saved.language = 'en'
  h.search.regex = true
  const undo = await h
    .open()
    .confirm(plan, { ...h.request, callId: 'undo' }, plan.confirmations, 'undo')
  assert.ok(undo.ok, JSON.stringify(undo))
  assert.equal(h.saved.themeMode, 'light')
  assert.equal(h.search.matchCase, false)
  assert.equal(h.saved.windowMode, 'medium')
  assert.deepEqual((await h.open().read()).rules, {})
  assert.equal(h.saved.language, 'en')
  assert.equal(h.search.regex, true)
})
test('PRO-01 missing items, retained icons, cross-mode scope and layout-only restart undo', async t => {
  const h = fixture(t)
  h.snapshot.library.current = layout(['b', 'lost'])
  const scene = await h.add({ layout: true, settings: [], search: [], rules: {} })
  h.context.layoutMode = 'scroll'
  h.saved.launchpadGridViewMode = 'scroll'
  const denied = await h.preview(scene)
  assert.ok(denied.blocked)
  assert.ok(denied.notices.some(n => n.code === 'missing' && n.key === 'lost'))
  assert.ok(denied.notices.some(n => n.code === 'retained' && n.key === 'a'))
  h.context.scope.operations.push('layout.crossMode')
  const { plan } = await h.preview(scene)
  const original = h.db.get(SCROLL_LAYOUT_KEY)
  const result = await h.service.confirm(plan, h.request, plan.confirmations)
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal(h.saved.launchpadGridViewMode, 'paged')
  assert.equal(h.db.get(SCROLL_LAYOUT_KEY), original)
  assert.equal((await readLayoutStrict('paged')).slots[0], 'b')
  h.snapshot.library.current = await readLayoutStrict('paged')
  h.context.layoutMode = 'paged'
  const saved = await h.service.save(h.context, 1, 'Snapshot', {
    layout: true,
    settings: [],
    search: [],
    rules: {},
  })
  assert.ok(saved.ok, JSON.stringify(saved))
  assert.equal((await h.preview(scene)).plan, null)
  h.context.layoutMode = 'scroll'
  const undo = await h
    .open()
    .confirm(plan, { ...h.request, callId: 'undo' }, plan.confirmations, 'undo')
  assert.ok(undo.ok, JSON.stringify(undo))
  assert.equal((await readLayoutStrict('paged')).slots[0], 'a')
  assert.equal(h.saved.launchpadGridViewMode, 'scroll')
  assert.equal(h.db.get(SCROLL_LAYOUT_KEY), original)
})
test('PRO-01 scrolling scene restores only its own group and refuses undo over subsequent edits', async t => {
  const h = fixture(t)
  h.context.layoutMode = h.snapshot.library.mode = h.saved.launchpadGridViewMode = 'scroll'
  h.context.scope.allowedIds.push('library:scroll', 'g')
  const scroll = name => ({
    ...layout(),
    scrollGroups: [{ id: 'g', icon: 'grid', name, itemIds: ['a', 'b'] }],
  })
  h.snapshot.library.current = scroll('Work')
  const scene = await h.add({ layout: true, settings: [], search: [], rules: {} })
  h.db.set(SCROLL_LAYOUT_KEY, JSON.stringify(scroll('Home')))
  h.snapshot.library.current = await readLayoutStrict('scroll')
  const untouched = h.db.get(LAYOUT_KEY)
  const { plan } = await h.preview(scene)
  const result = await h.service.confirm(plan, h.request, plan.confirmations)
  assert.ok(result.ok, JSON.stringify(result))
  assert.equal((await readLayoutStrict('scroll')).scrollGroups[0].name, 'Work')
  h.db.set(SCROLL_LAYOUT_KEY, JSON.stringify(scroll('Another edit')))
  const undo = await h
    .open()
    .confirm(plan, { ...h.request, callId: 'undo' }, plan.confirmations, 'undo')
  assert.equal(undo.reason, 'conflict')
  assert.equal((await readLayoutStrict('scroll')).scrollGroups[0].name, 'Another edit')
  assert.equal(h.db.get(LAYOUT_KEY), untouched)
})
test('PRO-01 changing a selected search field elsewhere prevents every write; cancelled preview stays cancelled', async t => {
  const h = fixture(t),
    scene = await h.add(),
    { plan } = await h.preview(scene)
  h.search.matchCase = true
  assert.equal((await h.service.confirm(plan, h.request, plan.confirmations)).reason, 'conflict')
  assert.deepEqual(h.writes, [])
  const second = await h.preview(scene)
  assert.ok((await h.service.cancel(second.plan)).ok)
  assert.equal(
    (await h.service.confirm(second.plan, h.request, second.plan.confirmations)).reason,
    'cancelled'
  )
  assert.deepEqual(h.writes, [])
})
const onlyLayout = { layout: true, settings: [], search: [], rules: {} }
function protect(h, ...topics) {
  h.policy.revision++
  h.policy.entries = topics.map(topic => ({
    topic,
    origin: 'user',
    choice: 'protect',
    paused: false,
  }))
}
for (const topic of ['dock', 'widgets', 'folders', 'sidebar', 'grouping'])
  test(`PRO-01 pure paged swap does not affect protected ${topic} during preview, commit or restart undo`, async t => {
    const h = fixture(t),
      scene = await h.add(onlyLayout)
    protect(h, topic)
    const { plan, blocked } = await h.preview(scene)
    assert.equal(blocked, false)
    assert.deepEqual(
      plan.diffs.map(d => d.capabilityId),
      ['scene.layout']
    )
    assert.ok((await h.service.confirm(plan, h.request, plan.confirmations)).ok)
    assert.equal((await readLayoutStrict('paged')).slots[0], 'b')
    assert.ok(
      (await h.open().confirm(plan, { ...h.request, callId: 'undo' }, plan.confirmations, 'undo'))
        .ok
    )
    assert.equal((await readLayoutStrict('paged')).slots[0], 'a')
  })
test('PRO-01 unchanged measured layout does not block independent theme switch under layout protection', async t => {
  const h = fixture(t)
  h.snapshot.library.current = layout()
  const scene = await h.add({ ...onlyLayout, settings: ['themeMode'] })
  protect(h, 'layout', 'icons', 'dock', 'sidebar', 'folders', 'widgets')
  const { plan, blocked } = await h.preview(scene)
  assert.equal(blocked, false)
  assert.deepEqual(
    plan.diffs.map(d => d.key),
    ['themeMode']
  )
  const original = h.db.get(LAYOUT_KEY)
  assert.ok((await h.service.confirm(plan, h.request, plan.confirmations)).ok)
  assert.equal(h.saved.themeMode, 'dark')
  assert.equal(h.db.get(LAYOUT_KEY), original)
})
const withDock = () => ({ ...layout(), dockKeys: ['a'], slots: ['b', null, null, null] })
const withFolder = children => ({
  ...layout(),
  items: [{ type: 'folder', id: 'f', name: 'F', children, size: '1x1' }],
  slots: ['folder:f', null, null, null],
})
const withWidget = slots => ({
  ...layout(),
  items: [
    ...layout().items,
    { type: 'widget', id: 'w', provider: 'clock', label: 'Clock', spanX: 1, spanY: 1 },
  ],
  slots,
})
const withGroup = itemIds => ({
  ...layout(),
  scrollGroups: [{ id: 'g', name: 'Work', icon: 'grid', itemIds }],
})
for (const [topic, original, target] of [
  ['dock', layout(), withDock()],
  ['folders', withFolder(['a', 'b']), withFolder(['b', 'a'])],
  ['widgets', withWidget(['a', 'b', 'widget:w', null]), withWidget(['widget:w', 'b', 'a', null])],
  ['sidebar', withGroup(['a', 'b']), withGroup(['b', 'a'])],
  ['grouping', withGroup(['a', 'b']), withGroup(['b', 'a'])],
  ['icons', layout(), layout(['b', 'a'])],
])
  test(`PRO-01 actual ${topic} effect is protected before preview, after preview and during undo`, async t => {
    const h = fixture(t),
      mode = original.scrollGroups ? 'scroll' : 'paged',
      key = mode === 'scroll' ? SCROLL_LAYOUT_KEY : LAYOUT_KEY
    h.context.layoutMode = h.saved.launchpadGridViewMode = h.snapshot.library.mode = mode
    h.context.scope.allowedIds.push('library:scroll', 'folder:f', 'widget:w', 'g')
    h.snapshot.library.current = target
    const scene = await h.add(onlyLayout)
    h.db.set(key, JSON.stringify(original))
    h.snapshot.library.current = await readLayoutStrict(mode)
    protect(h, topic)
    const result = await h.preview(scene)
    assert.ok(
      result.blocked && result.notices.some(n => n.code === 'protected'),
      JSON.stringify(result)
    )
    assert.equal(result.plan, null)
    protect(h)
    const { plan } = await h.preview(scene)
    assert.ok(plan)
    protect(h, topic)
    assert.equal((await h.service.confirm(plan, h.request, plan.confirmations)).reason, 'protected')
    assert.equal(h.db.get(key), JSON.stringify(original))
    protect(h)
    const fresh = (await h.preview(scene)).plan
    assert.ok((await h.service.confirm(fresh, h.request, fresh.confirmations)).ok)
    const changed = h.db.get(key)
    protect(h, topic)
    const undo = await h
      .open()
      .confirm(fresh, { ...h.request, callId: 'undo' }, fresh.confirmations, 'undo')
    assert.equal(undo.reason, 'protected')
    assert.equal(h.db.get(key), changed)
  })
test('PRO-01 protection added during approval prevents the first layout write', async t => {
  const h = fixture(t),
    scene = await h.add(onlyLayout),
    { plan } = await h.preview(scene)
  const before = h.db.get(LAYOUT_KEY)
  h.fail.afterApproval = () => protect(h, 'icons')
  const result = await h.service.confirm(plan, h.request, plan.confirmations)
  assert.equal(result.ok, false)
  assert.equal(h.db.get(LAYOUT_KEY), before)
  assert.deepEqual(h.writes, [])
})
test('PRO-01 measured impact rejects unknown objects, incomplete scope and missing pair; summaries cannot assert a safe layout', () => {
  const d = {
    kind: 'action',
    capabilityId: 'scene.layout',
    targetIds: ['library:paged', 'a', 'b'],
    before: 'paged',
    after: '{}',
  }
  assert.throws(() => scenarioImpacts(d), /missing/)
  const pair = { mode: 'paged', original: layout(), draft: withDock() }
  assert.throws(() => scenarioImpacts({ ...d, capabilityId: 'unknown' }, pair), /invalid/)
  assert.throws(() => scenarioImpacts({ ...d, targetIds: ['library:paged'] }, pair), /protected/)
  assert.throws(
    () => scenarioImpacts(d, { ...pair, draft: { ...layout(), dockKeys: ['unknown'] } }),
    /invalid/
  )
  const impact = scenarioImpacts(d, pair).find(i => i.id === 'a')
  assert.deepEqual(new Set(impact.topics), new Set(['layout', 'dock', 'icons']))
})
test('PRO-01 preference revision changed without a new lock still requires replanning', async t => {
  const h = fixture(t),
    scene = await h.add(onlyLayout),
    { plan } = await h.preview(scene)
  h.policy.revision++
  assert.equal((await h.service.confirm(plan, h.request, plan.confirmations)).reason, 'conflict')
  assert.equal((await readLayoutStrict('paged')).slots[0], 'a')
})
test('PRO-01 protected widget stays in its cell during a permitted swap of neighboring icons', async t => {
  const h = fixture(t)
  h.context.scope.allowedIds.push('widget:w')
  h.snapshot.library.current = withWidget(['b', 'a', 'widget:w', null])
  h.db.set(LAYOUT_KEY, JSON.stringify(withWidget(['a', 'b', 'widget:w', null])))
  const scene = await h.add(onlyLayout)
  protect(h, 'widgets')
  const { plan, blocked } = await h.preview(scene)
  assert.equal(blocked, false)
  assert.ok((await h.service.confirm(plan, h.request, plan.confirmations)).ok)
  assert.deepEqual((await readLayoutStrict('paged')).slots, ['b', 'a', 'widget:w', null])
})
for (const restore of [false, true])
  test(`PRO-01 late layout failure compensates settings, search and rules; manual=${restore}`, async t => {
    const h = fixture(t)
    protect(h, 'dock', 'widgets', 'folders', 'sidebar')
    const scene = await h.add({ ...h.selection, layout: true }),
      { plan } = await h.preview(scene)
    h.fail.layout = true
    h.fail.restore = restore
    const result = await h.service.confirm(plan, h.request, plan.confirmations)
    assert.equal(result.ok, false)
    assert.equal(result.partial?.state, restore ? 'partial' : 'failed', JSON.stringify(result))
    assert.equal(h.search.matchCase, false)
    assert.deepEqual((await h.service.read()).rules, {})
    if (restore) assert.ok(result.partial.outcomes.some(o => o.state === 'manual'))
    else assert.equal(h.saved.themeMode, 'light')
  })
test('PRO-01 protected policy, stale preview, unselected linked fields, revoked approval, denied inputs', async t => {
  const h = fixture(t)
  for (const key of [
    'launchpadShortcut',
    'deleteIconSourceFile',
    'apiKey',
    'moveDroppedFiles',
    'launchOnStartup',
  ])
    assert.equal(
      (await h.service.save(h.context, 0, 'Invalid', { ...h.selection, settings: [key] })).reason,
      'protected'
    )
  assert.equal(
    (await h.service.save(h.context, 0, 'Invalid', { ...h.selection, rules: { dock: 'protect' } }))
      .reason,
    'invalid'
  )
  const scene = await h.add()
  h.policy.entries = [{ topic: 'theme', origin: 'user', choice: 'protect', paused: false }]
  assert.ok((await h.preview(scene)).blocked)
  h.policy.entries = []
  const { plan } = await h.preview(scene)
  h.fail.deny = true
  assert.equal((await h.service.confirm(plan, h.request, plan.confirmations)).reason, 'denied')
  h.fail.deny = false
  h.fail.stale = true
  assert.equal((await h.service.confirm(plan, h.request, plan.confirmations)).reason, 'conflict')
  assert.deepEqual(h.writes, [])
  h.fail.stale = false
  const accent = await h.service.save(h.context, 1, 'Accent', {
    ...h.selection,
    settings: ['themeAccentColor'],
  })
  h.context.scope.allowedIds.push(accent.value.id, 'autoExtractThemeColor')
  assert.ok((await h.preview(accent.value)).notices.some(n => n.code === 'linked'))
})
