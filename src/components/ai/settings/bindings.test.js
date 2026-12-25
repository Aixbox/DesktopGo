import test from 'node:test'
import assert from 'node:assert/strict'
import { F1, F2 } from '../contracts/tests/fixtures'
import {
  createWallpaperBindings,
  createPlanGridReader,
  querySettings,
  settingDefaults,
  planSettings,
  targetGrid,
} from './index'

const version = { baseline: 'b5', revision: 17 }
const local = (source, data = 'QUJD') => ({ source, image: `data:image/png;base64,${data}` })
const snapshot = bindings => {
  const value = bindings.snapshot()
  assert.ok(value)
  return { ...value, saved: { ...settingDefaults, ...value.saved } }
}
const setSource = value => ({ op: 'set', key: 'launchpadBackgroundSource', value })
const setImage = resourceId => ({
  op: 'set',
  key: 'launchpadBackgroundImage',
  value: { resourceId },
})
const reset = { op: 'reset-category', category: 'wallpaper' }
const commons = 'commons:File:私人标题 – A long private photo (2023).jpg'
const sources = [
  commons,
  'wallhaven:x8q9j3',
  'pexels:1533720',
  'bing:OHR.Private.Hill_ZH-CN00123',
  'bing-daily:OHR.Past_EN-US098',
]

for (const [i, source] of sources.entries())
  test(`SET-02: saved gallery ${source.split(':')[0]} is readable and resettable without a grant to reselect it`, async () => {
    const saved = local(source)
    const next = local(sources[(i + 1) % sources.length], 'REVG')
    const state = { ...version, saved, effective: saved, authorized: [next] }
    const bindings = createWallpaperBindings(() => state)
    const s = snapshot(bindings)
    assert.deepEqual(snapshot(bindings), s)
    const q = querySettings(s, { category: 'wallpaper' })
    const row = q.items.find(item => item.key === 'launchpadBackgroundSource')
    assert.ok(row.saved)
    assert.equal(row.effective, row.saved)
    const ref = s.wallpapers[0]
    assert.ok(row.choices.some(c => c.resourceId === ref.resourceId))
    assert.equal(
      planSettings(s, [setImage(s.saved.launchpadBackgroundImage.resourceId)]).reason,
      'unavailable'
    )
    for (const action of [
      setSource(ref.source),
      setImage(ref.resourceId),
      reset,
      setSource('builtin:sunny-clouds'),
    ]) {
      const result = planSettings(s, [action])
      assert.equal(result.ok, true)
      const { draft } = result.value
      const restoring = action === reset || action.value === 'builtin:sunny-clouds'
      assert.equal(
        draft.target.launchpadBackgroundSource,
        restoring ? settingDefaults.launchpadBackgroundSource : ref.source
      )
      assert.doesNotMatch(
        JSON.stringify([s, q, result]),
        /私人标题|private|\.jpg|OHR\.|data:image|QUJD|REVG|https?:|[?&]token=/i
      )
      let applied
      const outcome = await bindings.withResolved(version, draft.target, async local => {
        applied = local
        return { ok: true, value: null }
      })
      assert.equal(outcome.ok, true)
      if (restoring) assert.equal(applied.source, settingDefaults.launchpadBackgroundSource)
      else assert.deepEqual(applied, next)
    }
  })

test('SAFE-02: reject unbound, altered, revoked, remote and mismatched resources; no raw callback errors', async () => {
  const approved = local(commons)
  const state = {
    ...version,
    saved: local('custom'),
    authorized: [
      approved,
      local('anything:123'),
      local('pexels:42?token=PRIVATE'),
      local('commons:File:C:/PRIVATE.jpg'),
      { source: 'wallhaven:123456', image: 'https://PRIVATE/?token=x' },
    ],
  }
  const bindings = createWallpaperBindings(() => state)
  const s = snapshot(bindings)
  assert.equal(s.wallpapers.length, 1)
  const [ref] = s.wallpapers
  assert.match(ref.source, /^commons:[0-9a-f-]{36}$/)
  assert.doesNotMatch(JSON.stringify(s), /PRIVATE|\.jpg|https:|data:/)
  const target = planSettings(s, [setImage(ref.resourceId)]).value.draft.target
  const never = async () => {
    assert.fail('unauthorized callback')
  }
  const denied = async (version, candidate) => {
    const result = await bindings.withResolved(version, candidate, never)
    assert.ok(['denied', 'invalid', 'conflict'].includes(result.reason))
  }
  for (const forged of [
    commons,
    'wallhaven:not-authorized',
    'pexels:111',
    'commons:fake',
    'https://PRIVATE/?token=x',
    'C:/PRIVATE.jpg',
  ]) {
    const result = planSettings(s, [setSource(forged)])
    assert.equal(result.ok, false)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|私人标题|\.jpg/)
    await denied(version, { ...target, launchpadBackgroundSource: forged })
  }
  await denied(version, { ...target, launchpadBackgroundImage: { resourceId: 'wall:7' } })
  await denied({ ...version, baseline: F2.changedBaseline }, target)
  await denied({ ...version, revision: 18 }, target)
  const failed = await bindings.withResolved(version, target, async () => {
    throw Error(commons)
  })
  assert.deepEqual(failed, { ok: false, reason: 'failed' })
  state.authorized = [local(commons, 'R0hJ')]
  await denied(version, target)
  state.authorized = []
  await denied(version, target)
  assert.equal(planSettings(snapshot(bindings), [setImage(ref.resourceId)]).reason, 'unavailable')
})

test('W02: repeated plan edits keep the initial settings version, reject stale host and stale plan measurements', () => {
  const initial = { ...version, saved: { ...settingDefaults, ...F1.initial.settings } }
  const measure = createPlanGridReader(initial, F1.first.plan.planId)
  for (const { plan, preview } of [F1.first, F1.dragged, F1.final]) {
    const draft = { ...preview.settings, baseline: initial.baseline, revision: plan.revision }
    assert.equal(targetGrid(initial, draft).reason, 'conflict')
    const result = measure(initial, draft, plan, plan)
    assert.equal(result.ok, true)
    assert.equal(result.value.settings.iconSize, 'small')
    assert.equal(result.value.settings.launchpadGridViewMode, 'scroll')
    assert.equal(draft.revision, plan.revision)
    for (const changed of [{ revision: 18 }, { baseline: F2.changedBaseline }])
      assert.equal(measure({ ...initial, ...changed }, draft, plan, plan).reason, 'conflict')
    assert.equal(
      measure(initial, draft, plan, { ...plan, revision: plan.revision + 1 }).reason,
      'conflict'
    )
    assert.equal(measure(initial, draft, plan, { ...plan, planId: 'another' }).reason, 'conflict')
    assert.equal(
      measure(initial, { ...draft, baseline: F2.changedBaseline }, plan, plan).reason,
      'conflict'
    )
  }
})
