import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { renderModule } from '../renderAiTestModule.js'
import { createCapabilityRegistry, success, refuse, checkScope } from '../contracts/index.ts'
import {
  registerPreferenceCapabilities,
  resolvePreference,
  checkPreferenceWrite,
  protectScope,
  previewPreference,
} from './index.ts'
import { preferenceMessages } from './messages.ts'

function fixture() {
  return {
    revision: 7,
    entries: [
      { topic: 'dock', choice: 'protect', origin: 'user', paused: false, note: 'PRIVATE' },
      { topic: 'grouping', choice: 'sidebar', origin: 'user', paused: false },
      { topic: 'search', choice: 'avoid', origin: 'inferred', paused: false },
    ],
    deleted: ['folders'],
    undoTopic: 'dock',
    hasLegacyRules: false,
    rules: ['PRIVATE'],
    runs: [{ name: 'PRIVATE' }],
  }
}

test('MEM-01 protection > task > explicit > inference; task requirements are ephemeral', () => {
  const m = fixture(),
    initial = structuredClone(m)
  assert.equal(resolvePreference(m, 'dock', 'prefer').choice, 'protect')
  assert.equal(resolvePreference(m, 'grouping', 'folders').origin, 'task')
  assert.equal(resolvePreference(m, 'grouping').choice, 'sidebar')
  assert.equal(resolvePreference(m, 'search').origin, 'inferred')
  assert.equal(resolvePreference(m, 'search', 'prefer').choice, 'prefer')
  assert.deepEqual(m, initial)
  m.hasLegacyRules = true
  assert.equal(resolvePreference(m, 'search'), null)
  m.entries[0].paused = true
  assert.equal(resolvePreference(m, 'dock'), null)
  for (const topic of ['dock', 'folders'])
    assert.deepEqual(
      previewPreference(m, { op: 'infer', topic, choice: 'avoid' }),
      refuse('protected')
    )
})

test('MEM-01 scene and automation guard check all concrete effects, fail closed and preserve existing locks', async () => {
  const m = fixture(),
    read = async () => m
  const impacts = [
    { id: 'mixed', topics: ['layout'] },
    { id: 'mixed', topics: ['dock'] },
    { id: 'free', topics: ['sidebar'] },
  ]
  const scope = protectScope(
    m,
    { allowedIds: ['mixed', 'free', 'unknown'], operations: ['apply'], protectedIds: ['locked'] },
    impacts
  )
  assert.deepEqual(scope.protectedIds, ['locked', 'mixed', 'unknown'])
  assert.deepEqual(checkScope(scope, 'apply', ['mixed']), refuse('protected'))
  assert.deepEqual(checkScope(scope, 'apply', ['free']), success(null))
  assert.deepEqual(await checkPreferenceWrite(7, impacts, read), refuse('protected'))
  assert.deepEqual(await checkPreferenceWrite(7, [], read), refuse('missing'))
  assert.deepEqual(
    await checkPreferenceWrite(7, [{ id: 'x', topics: [] }], read),
    refuse('protected')
  )
  assert.deepEqual(
    await checkPreferenceWrite(7, impacts, async () => {
      throw Error()
    }),
    refuse('unavailable')
  )
  m.revision++
  m.entries[0].paused = true
  assert.deepEqual(await checkPreferenceWrite(7, impacts, read), refuse('conflict'))
  assert.deepEqual(await checkPreferenceWrite(8, impacts, read), success(null))
})

test('MEM-01 scoped tools return no private data, cannot authorize, write or resurrect deleted topics', async () => {
  const memory = fixture(),
    initial = structuredClone(memory),
    reviews = []
  const scope = {
    operations: ['preferences.query', 'preferences.plan'],
    allowedIds: ['preferences.dock', 'preferences.folders', 'preferences.grouping'],
    protectedIds: [],
  }
  const registry = createCapabilityRegistry({
    now: () => 0,
    current: () => success({ callerId: 'local', version: 1, expiresAt: 100, scope }),
    consume: assert.fail,
  })
  const context = { callerId: 'local', mode: 'collaborate', authorizationVersion: 1, scope }
  const controller = new AbortController()
  let allowed = true
  const unregister = registerPreferenceCapabilities(registry, {
    current: () => (allowed ? success(null) : refuse('expired')),
    read: async () => memory,
    review: d => reviews.push(d),
  })
  const run = (args, id = 'preferences.plan') =>
    registry.execute(
      { id, version: 1, args },
      { context, signal: controller.signal, callId: 'call', confirmation: null }
    )
  const query = await run({ topic: 'dock' }, 'preferences.query')
  assert.equal(query.value.entry.choice, 'protect')
  assert.ok(!JSON.stringify(query).includes('PRIVATE'))
  const change = { op: 'pause', topic: 'dock' }
  assert.deepEqual(await run({ ...change, approved: true }), refuse('invalid'))
  assert.deepEqual(await run({ op: 'infer', topic: 'dock', choice: 'prefer' }), refuse('protected'))
  assert.deepEqual(
    await run({ op: 'infer', topic: 'folders', choice: 'avoid' }),
    refuse('protected')
  )
  assert.deepEqual(await run({ op: 'set', topic: 'grouping', choice: 'avoid' }), refuse('invalid'))
  assert.deepEqual(await run({ op: 'set', topic: 'theme', choice: 'prefer' }), refuse('denied'))
  context.mode = 'suggest'
  assert.deepEqual(await run(change), refuse('denied'))
  context.mode = 'auto'
  const draft = await run(change)
  assert.equal(draft.value.next, 'review-in-local-preferences')
  assert.ok(!JSON.stringify(draft).includes('PRIVATE'))
  allowed = false
  assert.deepEqual(await run(change), refuse('expired'))
  controller.abort()
  assert.deepEqual(await run(change), refuse('cancelled'))
  assert.deepEqual(reviews, [{ revision: 7, change }])
  assert.deepEqual(memory, initial)
  unregister()
  assert.deepEqual(registry.list(), [])
})

test('MEM-01 bilingual local editor shows source, paused state, notes and undo; busy disables controls', () => {
  const memory = fixture()
  memory.entries[0].paused = true
  for (const language of ['zh', 'en']) {
    const t = preferenceMessages[language]
    const { PreferenceEditor } = renderModule('./preferences/PreferenceEditor.tsx', {
      react: {
        ...React,
        useState: initial => React.useState(initial === undefined ? memory : initial),
      },
      '../../../lib/i18n/language': { getCurrentLanguage: () => language },
      '../../ui/button': { Button: 'button' },
      '../agentMemory': { preferenceTopics: ['dock', 'grouping', 'search'] },
      './messages': { preferenceMessages },
    })
    const html = renderToStaticMarkup(React.createElement(PreferenceEditor, { busy: true }))
    for (const label of [
      t.title,
      t.inferred,
      t.user,
      t.paused,
      t.undo,
      t.discard,
      t.delete,
      t.resume,
      t.note,
      'PRIVATE',
    ])
      assert.ok(html.includes(label), label)
    assert.match(html, /<fieldset disabled/)
  }
})
