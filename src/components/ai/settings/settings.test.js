import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { createCapabilityRegistry, success } from '../contracts/index'
import { F1, F2, fakeHost } from '../contracts/tests/fixtures'
import {
  catalog,
  catalogKeys,
  settingKeys,
  settingDefaults,
  settingsCoverage,
  querySettings,
  planSettings,
  targetGrid,
  registerSettingsCapabilities,
  settingTargets,
  shortcutIdentity,
} from './index'

const state = (overrides = {}) => ({
  baseline: 'b5',
  revision: 1,
  saved: { ...settingDefaults, ...overrides },
})
const set = (key, value) => ({ op: 'set', key, value })
const reset = key => ({ op: 'reset', key })
const adjust = (key, steps) => ({ op: 'adjust', key, steps })
const category = category => ({ op: 'reset-category', category })
function plan(s, ...changes) {
  const result = planSettings(s, changes)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.ok(result.value.affected.every(k => settingTargets(changes).includes(k)))
  return result.value
}

test('SET-02: catalog covers the actual SettingValueMap and agrees with store literals without loading a LazyStore', () => {
  const file = ts.createSourceFile(
    'settingsStore.ts',
    readFileSync(new URL('../../../lib/settingsStore.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const map = file.statements.find(
    s => ts.isTypeAliasDeclaration(s) && s.name.text === 'SettingValueMap'
  )
  const fields = map.type.members.map(m => m.name.text).sort()
  assert.deepEqual([...catalogKeys].sort(), fields)
  assert.equal(fields.length, 38)
  assert.deepEqual(settingsCoverage.map(c => c.key).sort(), fields)
  for (const row of settingsCoverage) {
    assert.ok(row.entry.section && row.authorization.risk && row.tests.length && row.priority)
    if (!row.capabilities.includes('settings.plan')) assert.ok(row.gap.zh && row.gap.en)
  }
  assert.deepEqual(
    Object.keys(settingDefaults).sort(),
    fields.filter(k => k !== 'onboardingPending')
  )
  const defaults = file.statements
    .filter(ts.isVariableStatement)
    .flatMap(s => s.declarationList.declarations)
    .find(d => d.name.getText() === 'DEFAULT_SETTINGS')
  for (const p of defaults.initializer.properties) {
    const key = p.name.text
    if (key === 'onboardingPending' || catalog[key][2] === 'directory') continue
    const init = p.initializer
    if (ts.isStringLiteral(init)) assert.equal(settingDefaults[key], init.text)
    if (['true', 'false'].includes(init.getText()))
      assert.equal(settingDefaults[key], init.getText() === 'true')
  }
  const all = querySettings(state(), { limit: 38 })
  assert.equal(all.total, 38)
  for (const item of all.items) {
    assert.ok(
      item.name && item.englishName && item.purpose.zh && item.purpose.en && item.entry.section
    )
    if (item.preview !== 'none') assert.deepEqual(plan(state(), reset(item.key)).draft.diffs, [])
  }
})

test('P0-07: paged, bilingual, read-only inspection separates observed, unavailable and unknown', () => {
  const snapshot = state({ iconSize: 'large', launchOnStartup: true })
  snapshot.effective = { iconSize: 'medium', launchOnStartup: false }
  snapshot.unavailable = ['fileDialogSearchEnabled']
  let writes = 0
  snapshot.saved = new Proxy(Object.freeze(snapshot.saved), {
    set() {
      writes++
      throw Error()
    },
    get(obj, k) {
      assert.notEqual(k, 'onboardingPending')
      return obj[k]
    },
  })
  const [item] = querySettings(snapshot, { query: '能把图标小一点吗？' }).items
  assert.deepEqual(
    [item.key, item.saved, item.effective, item.defaultValue],
    ['iconSize', 'large', 'medium', 'medium']
  )
  assert.equal(querySettings(snapshot, { query: 'icon size' }).items[0].key, 'iconSize')
  assert.equal(querySettings(snapshot, { query: '底栏' }).items[0].key, 'dockEnabled')
  assert.equal(querySettings(snapshot, { category: 'icons', limit: 2, offset: 2 }).items.length, 2)
  const items = querySettings(snapshot, { limit: 38 }).items
  assert.equal(items.find(i => i.key === 'dockEnabled').status, 'unknown')
  assert.equal(items.find(i => i.key === 'fileDialogSearchEnabled').status, 'unavailable')
  assert.equal(items.find(i => i.key === 'launchOnStartup').effective, false)
  assert.equal(items.find(i => i.key === 'onboardingPending').entry.id, 'reopen-onboarding')
  assert.equal(querySettings(snapshot, { query: '模型服务商' }).links[0].section, 'ai')
  assert.equal(
    querySettings(snapshot, { query: '结果排序' }).links.some(l => l.section === 'search'),
    true
  )
  assert.equal(writes, 0)
})

test('P0-07: relative stops, invalid batches and isolated resets never mutate inputs', () => {
  const s = state({
    iconSize: 'small',
    iconOpacity: 55,
    titleLineCount: 'one',
    themeMode: 'dark',
    dockEnabled: false,
  })
  const original = structuredClone(s)
  const lower = planSettings(s, [set('dockEnabled', true), adjust('iconSize', -1)])
  assert.equal(lower.code, 'lower')
  assert.match(lower.message.zh, /下限/)
  assert.equal(lower.value, undefined)
  assert.equal(planSettings(s, [adjust('iconOpacity', 50)]).code, 'upper')
  assert.equal(planSettings(s, [set('iconOpacity', 29)]).code, 'lower')
  assert.equal(planSettings(s, [adjust('iconOpacity', 0)]).reason, 'invalid')
  assert.equal(planSettings(s, [adjust('iconSize', 1), reset('iconSize')]).reason, 'conflict')
  assert.deepEqual(plan(s, category('icons')).draft.target, {
    iconSize: 'medium',
    iconOpacity: 100,
    titleLineCount: 'two',
  })
  assert.deepEqual(plan(s, adjust('iconOpacity', -2)).draft.target, { iconOpacity: 53 })
  assert.deepEqual(plan(s, reset('iconSize')).draft.target, { iconSize: 'medium' })
  assert.deepEqual(s, original)
})

test('F1: target geometry precedes layout, stale revision and unsupported style rejected', () => {
  const s = state(F1.initial.settings)
  const combo = [adjust('iconSize', -1), set('launchpadGridViewMode', 'scroll')]
  const { draft } = plan(s, ...combo)
  assert.deepEqual(draft.target, F1.final.preview.settings.target)
  const result = plan(
    s,
    ...combo,
    set('windowMode', 'fullscreen'),
    set('dockEnabled', false),
    set('windowPersistent', false)
  )
  assert.deepEqual(result.remeasure, [
    'launchpadGridViewMode',
    'windowMode',
    'windowPersistent',
    'dockEnabled',
    'iconSize',
  ])
  const grid = targetGrid(s, result.draft).value.settings
  assert.equal(grid.dockEnabled, false)
  assert.equal(grid.iconSize, 'small')
  assert.equal(grid.launchpadGridViewMode, 'scroll')
  assert.equal(grid.windowMode, 'fullscreen')
  assert.equal('dockKeys' in grid, false)
  assert.deepEqual(result.draft.diffs.find(d => d.key === 'dockEnabled').dependsOn, [
    'setting:launchpadGridViewMode',
  ])
  assert.equal(targetGrid({ ...s, baseline: F2.changedBaseline }, draft).reason, 'conflict')
  assert.equal(targetGrid({ ...s, revision: 3 }, draft).reason, 'conflict')
  assert.equal(planSettings(s, [set('windowStyle', 'mica')]).reason, 'invalid')
  assert.equal(
    planSettings(state({ windowStyle: 'legacy' }), [set('windowMode', 'large')]).reason,
    'conflict'
  )
})

test('wallpaper references are paired, extraction obeys the target state, reset is local', () => {
  const s = state()
  s.wallpapers = [{ resourceId: 'wall:7', source: 'custom', accentColor: '#1234AB' }]
  const image = set('launchpadBackgroundImage', { resourceId: 'wall:7' })
  const { draft, atomicGroups } = plan(s, image)
  assert.deepEqual(draft.target, {
    launchpadBackgroundImage: { resourceId: 'wall:7' },
    launchpadBackgroundSource: 'custom',
    themeAccentColor: '#1234ab',
  })
  assert.deepEqual(atomicGroups, [draft.diffs.map(d => d.id)])
  assert.deepEqual(plan(s, set('launchpadBackgroundSource', 'custom')).draft.target, draft.target)
  assert.equal(planSettings(s, [image, set('themeAccentColor', '#aaaaaa')]).code, 'color')
  assert.equal(
    planSettings(s, [image, set('launchpadBackgroundSource', 'builtin:sunny-clouds')]).reason,
    'conflict'
  )
  assert.equal(planSettings(state(), [image]).reason, 'unavailable')
  assert.equal(
    planSettings(s, [set('launchpadBackgroundImage', 'C:/secret/test.png')]).reason,
    'invalid'
  )
  assert.deepEqual(plan(s, set('themeAccentColor', '#AAAAAA')).draft.target, {
    autoExtractThemeColor: false,
    themeAccentColor: '#aaaaaa',
  })
  const off = plan(
    s,
    set('autoExtractThemeColor', false),
    image,
    set('themeAccentColor', '#aaaaaa')
  )
  assert.equal(off.draft.target.themeAccentColor, '#aaaaaa')
  const resetDraft = plan(state(draft.target), category('wallpaper')).draft
  assert.deepEqual(resetDraft.target, {
    launchpadBackgroundImage: settingDefaults.launchpadBackgroundImage,
    launchpadBackgroundSource: settingDefaults.launchpadBackgroundSource,
  })
})

test('F2: shortcuts are validated as a pair; L3 side effects and restart are never simulated', () => {
  const s = state()
  s.restartRequired = ['fileDialogSearchEnabled']
  assert.equal(
    planSettings(
      s,
      Object.entries(F2.shortcuts).map(([k, v]) => set(k, v))
    ).code,
    'shortcut'
  )
  assert.equal(
    planSettings(s, [
      set('launchpadShortcut', 'Ctrl+Alt+KeyK'),
      set('searchShortcut', 'alt+control+k'),
    ]).reason,
    'conflict'
  )
  for (const value of [
    'Ctrl+Ctrl',
    'Ctrl',
    'Space',
    'Ctrl+KeyK+Alt',
    'Cmd+Shift+NoSuchKey',
    'Ctrl+F25',
    'Ctrl+ArrowA',
  ])
    assert.equal(shortcutIdentity('launchpadShortcut', value), null)
  assert.equal(shortcutIdentity('searchShortcut', 'Control + Ctrl'), 'ctrl+ctrl')
  const result = plan(
    s,
    set('searchShortcut', 'Alt+KeyJ'),
    set('fileDialogSearchEnabled', true),
    set('launchOnStartup', false)
  )
  assert.deepEqual(result.restartRequired, ['fileDialogSearchEnabled'])
  assert.equal(result.separateConfirmations.length, 3)
  assert.ok(
    result.draft.diffs.every(
      d => d.preview === 'description' && d.risk === 'L3' && d.effective === null
    )
  )
  assert.equal(
    planSettings({ ...s, unavailable: ['fileDialogSearchEnabled'] }, [
      set('fileDialogSearchEnabled', true),
    ]).reason,
    'unavailable'
  )
})

test('SET-03: clear a wallpaper, retry drifted registration and detect active shortcut conflicts', () => {
  const s = state()
  s.effective = { launchOnStartup: false, searchShortcut: 'Alt+KeyJ', windowMode: 'large' }
  assert.deepEqual(plan(s, set('launchpadBackgroundImage', { resourceId: null })).draft.target, {
    launchpadBackgroundImage: { resourceId: null },
    launchpadBackgroundSource: '',
  })
  const retry = plan(s, set('launchOnStartup', true))
  assert.equal(retry.draft.diffs[0].effective, false)
  assert.deepEqual(retry.separateConfirmations, ['setting:launchOnStartup'])
  assert.equal(targetGrid(s, retry.draft).value.settings.windowMode, 'large')
  assert.equal(planSettings(s, [set('launchpadShortcut', 'Alt+J')]).code, 'shortcut')
  assert.equal(
    planSettings(s, [set('autoExtractThemeColor', 'false'), set('themeAccentColor', '#123456')]).ok,
    false
  )
})

test('SAFE-02: never expose paths, hidden artwork or internal state, direct personal actions to UI', () => {
  const secret = 'C:/PRIVATE/secret'
  const sensitive = {
    createFileTargetDir: secret,
    importedFilesDirectory: { configured: true, path: secret },
    hiddenIconsEntryAppearance: { name: secret, image: secret },
    launchpadBackgroundImage: { resourceId: secret },
    launchpadBackgroundSource: secret,
    themeAccentColor: secret,
    searchShortcut: secret,
  }
  const s = state(sensitive)
  s.effective = sensitive
  const response = querySettings(s, { limit: 38 })
  assert.ok(!JSON.stringify(response).includes('PRIVATE'))
  assert.deepEqual(response.items.find(i => i.key === 'createFileTargetDir').saved, {
    configured: true,
  })
  for (const key of settingKeys.filter(
    k => catalog[k][0] === 'files' || k === 'hiddenIconsEntryAppearance'
  )) {
    const result = planSettings(s, [reset(key)])
    assert.equal(result.reason, 'confirmation-required')
    assert.ok(result.entry.id)
  }
  assert.equal(planSettings(s, [category('files')]).code, 'manual')
  assert.equal(planSettings(s, [set('onboardingPending', true)]).reason, 'invalid')
  assert.deepEqual(plan(s, set('showHiddenIconsEntry', true)).separateConfirmations, [
    'setting:showHiddenIconsEntry',
  ])
})

test('registry: scoped reads, protected dependencies, no extra properties or stale snapshots', async () => {
  const { request } = fakeHost()
  const scope = {
    allowedIds: catalogKeys,
    protectedIds: ['autoExtractThemeColor'],
    operations: ['settings.query', 'settings.plan', 'settings.validate'],
  }
  const context = { ...request.context, scope }
  const registry = createCapabilityRegistry({
    current: () =>
      success({
        callerId: context.callerId,
        version: context.authorizationVersion,
        expiresAt: 100,
        scope,
      }),
    now: () => 1,
    consume: () => assert.fail('unexpected confirmation'),
  })
  const s = state({ iconSize: 'small' })
  let reads = 0
  const off = registerSettingsCapabilities(registry, () => {
    reads++
    return s
  })
  const run = (id, args, c = context) =>
    registry.execute({ id: `settings.${id}`, version: 1, args }, { ...request, context: c })
  const change = { changes: [adjust('iconSize', 1)] }
  assert.equal(
    (await run('plan', { changes: [set('themeAccentColor', '#ab12cf')] })).reason,
    'protected'
  )
  assert.equal((await run('plan', { ...change, approved: true })).reason, 'invalid')
  assert.equal((await run('plan', change, { ...context, mode: 'suggest' })).reason, 'denied')
  assert.equal(reads, 0)
  assert.equal((await run('query', { query: 'iconSize' })).value.items[0].saved, 'small')
  assert.equal((await run('validate', { changes: [adjust('iconSize', -1)] })).code, 'lower')
  assert.equal((await run('plan', change)).value.draft.target.iconSize, 'medium')
  s.baseline = F2.changedBaseline
  assert.equal((await run('plan', change)).reason, 'conflict')
  off()
  assert.deepEqual(registry.list(), [])
})
