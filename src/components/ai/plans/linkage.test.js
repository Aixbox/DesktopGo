import assert from 'node:assert/strict'
import test from 'node:test'
import { F1 } from '../contracts/tests/fixtures.ts'
import { createPlanCoordinator } from './index.ts'

const ok = value => ({ ok: true, value })
const base = F1.first.preview.settings.diffs[0]
const linked = ['launchpadBackgroundImage', 'launchpadBackgroundSource', 'themeAccentColor']
const context = {
  ...F1.first.plan.context,
  scope: {
    ...F1.first.plan.context.scope,
    allowedIds: [
      ...F1.first.plan.context.scope.allowedIds,
      ...linked,
      'launchpadShortcut',
      'searchShortcut',
    ],
  },
}
const request = { context, callId: 'w04', signal: new AbortController().signal, confirmation: null }
const version = { baseline: 'b5', revision: 27 }
const wallpaper = linked.map((key, i) => {
  const saved = [{ resourceId: null }, '', '#123456'][i]
  return {
    ...base,
    id: `setting:${key}`,
    key,
    saved,
    effective: saved,
    target: [{ resourceId: 'wall-1' }, 'custom', '#123222'][i],
    dependsOn: i ? [`setting:${linked[0]}`] : [],
  }
})
function fixture() {
  let journal = { version: 1, revision: 0, records: [] }
  const calls = [],
    scopes = [],
    measurements = []
  const storage = {
    read: async () => structuredClone(journal),
    write: async (next, rev) => {
      assert.equal(journal.revision, rev)
      journal = structuredClone(next)
    },
  }
  const host = {
    authority: {
      now: () => 1,
      current: () => ok({ scope: context.scope, version: 2, expiresAt: 5, callerId: 'local' }),
      consume: check => {
        scopes.push(check.confirmation.diffIds)
        return ok(null)
      },
    },
    resolve: async (_, d) =>
      ok({
        capability: { id: 'settings.apply', risk: d.risk, recoverable: true },
        targetIds: [d.key],
      }),
    settings: {
      apply: async diffs => {
        calls.push(diffs.map(d => d.id))
        return ok(
          diffs.map(d => ({
            state: 'applied',
            diffId: d.id,
            actual: { [d.key]: d.target },
            compensationRef: d.id,
          }))
        )
      },
    },
  }
  const pipeline = {
    measure: async (settings, ref) => {
      measurements.push([settings.baseline, settings.revision, ref.revision])
      return F1.first.preview.measurement
    },
    build: async ({ selected, previous }) => ({
      ...F1.first.preview,
      draft: previous?.draft ?? F1.first.preview.draft,
      actions: selected,
    }),
  }
  return {
    open: () => createPlanCoordinator(host, { storage, pipeline }),
    calls,
    scopes,
    measurements,
    storage,
  }
}

test('W04 atomic wallpaper group survives restart and cannot be split by edits, removal or partial selection', async () => {
  const { open, calls, storage } = fixture()
  const ids = wallpaper.map(d => d.id)
  const { value: plan } = await open().create(context, {
    settingsVersion: version,
    changes: wallpaper,
    atomicGroups: [ids],
  })
  assert.deepEqual((await storage.read()).records[0].atomicGroups, [ids])
  for (const patch of [
    { deselect: [ids[1]] },
    { remove: [ids[2]] },
    { changes: [{ ...wallpaper[1], target: 'builtin:1' }] },
    { atomicGroups: [], deselect: [ids[2]] },
  ]) {
    assert.equal((await open().revise(plan, patch)).reason, 'conflict')
  }
  const off = await open().revise(plan, { deselect: ids })
  assert.deepEqual(off.value.selectedDiffIds, [])
  assert.equal((await open().revise(off.value, { select: [ids[0]] })).reason, 'conflict')
  const { value: on } = await open().revise(off.value, { select: ids })
  assert.equal((await open().confirm(on, request, on.confirmations)).value.state, 'applied')
  assert.deepEqual(calls, [ids])
})

test('W04 linked L3 shortcuts need two separate approvals but reach W05 together', async () => {
  const { open, calls, scopes, storage } = fixture()
  const shortcuts = ['launchpadShortcut', 'searchShortcut'].map((key, i) => ({
    ...base,
    key,
    id: `setting:${key}`,
    saved: ['Ctrl+A', 'Ctrl+B'][i],
    effective: ['Ctrl+A', 'Ctrl+B'][i],
    target: ['Ctrl+B', 'Ctrl+A'][i],
    risk: 'L3',
    recovery: 'compensate',
  }))
  const ids = shortcuts.map(d => d.id)
  const { value: plan } = await open().create(context, {
    changes: shortcuts,
    settingsVersion: version,
    atomicGroups: [ids],
    separateConfirmations: ids,
  })
  assert.deepEqual((await storage.read()).records[0].separateConfirmations, ids)
  assert.equal(
    (await open().confirm(plan, request, plan.confirmations.slice(0, 1))).reason,
    'confirmation-required'
  )
  assert.deepEqual(scopes, [])
  assert.deepEqual(calls, [])
  assert.equal((await open().confirm(plan, request, plan.confirmations)).value.state, 'applied')
  assert.deepEqual(
    scopes,
    ids.map(id => [id])
  )
  assert.deepEqual(calls, [ids])
})

test('targetGrid sees the same settings snapshot across drag and revision; stale baseline is rejected before measuring', async () => {
  const { open, measurements } = fixture()
  const changes = F1.first.plan.diffs
  const { value: first } = await open().create(context, {
    settingsVersion: version,
    changes,
    layoutIds: changes.filter(d => d.kind === 'action').map(d => d.id),
  })
  const { value: dragged } = await open().edit({
    ...F1.dragged.preview.edits[0],
    planId: first.planId,
  })
  const { value: final } = await open().revise(dragged, { remove: ['theme'] })
  assert.deepEqual(measurements, [
    ['b5', 27, 1],
    ['b5', 27, 2],
    ['b5', 27, 3],
  ])
  assert.equal((await open().preview(final)).value.settings.revision, 27)
  assert.equal(
    (await open().revise(final, { context: { ...context, baseline: 'b6' } })).reason,
    'conflict'
  )
  assert.equal(
    (await open().revise(final, { settingsVersion: { ...version, revision: 28 } })).reason,
    'conflict'
  )
  assert.equal(measurements.length, 3)
})
