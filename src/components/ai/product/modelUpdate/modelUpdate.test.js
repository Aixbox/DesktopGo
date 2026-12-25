import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as react from 'react'
import { renderModule } from '../../renderAiTestModule.js'
import { createCapabilityRegistry, refuse, success } from '../../contracts/index.ts'
import { normalizeAiConfig } from '../../../../lib/aiConfigStore.ts'
import * as service from './service.ts'
import * as messages from './messages.ts'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { installAppUpdate } from '../../../../lib/updater.ts'

test('OPS-02 IPC forwards version and candidate only after approval and preserves the legacy call', async t => {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  const calls = []
  mockIPC((command, args) => {
    calls.push([command, args.expected])
  })
  const { run, ports, change, approve, state } = fixture()
  ports.install = installAppUpdate
  const args = await change('install')
  assert.equal((await run('install', args)).reason, 'confirmation-required')
  assert.equal(calls.length, 0)
  assert.equal((await run('install', args, approve('install', args))).ok, true)
  await installAppUpdate()
  assert.deepEqual(calls, [
    ['install_app_update', state.candidate],
    ['install_app_update', undefined],
  ])
})

const caps = service.modelUpdateCapabilities
function fixture() {
  const config = normalizeAiConfig({
    enabled: true,
    model: 'first',
    modelOptions: ['first', 'second', 'sk-fakepriv', 'https://secret', 'privateKey'],
    apiKey: 'privateKey',
    baseUrl: 'https://private.local',
    customPrompt: 'privatePrompt',
    limits: { second: { contextWindow: 16000, maxTokens: 3000 } },
  })
  const status = {
    currentVersion: '1.0.0',
    configured: true,
    target: 'windows-x86_64',
    endpoints: ['https://private.local'],
    message: 'privateMessage',
  }
  const state = {
    config,
    now: 1,
    approved: null,
    installs: 0,
    candidate: { version: '1.1.0', candidateId: 'internal-handle' },
    saves: 0,
    checks: 0,
    grant: true,
    release: {
      currentVersion: '1.0.0',
      version: '1.1.0',
      target: 'windows',
      body: 'Release <b>news</b> https://private.local sk-fakepriv',
      date: null,
    },
  }
  const ports = {
    version: async () => status.currentVersion,
    updater: async () => status,
    check: async () => {
      state.checks++
      return {
        ...status,
        available: !!state.release,
        update: state.release,
        candidate: state.candidate,
      }
    },
    install: async expected => {
      if (
        expected?.candidateId !== state.candidate.candidateId ||
        expected.version !== state.candidate.version
      )
        return Promise.reject('update-candidate-changed')
      state.installs++
    },
    load: async () => structuredClone(state.config),
    write: async work => work(ports),
    save: async c => {
      state.saves++
      state.config = structuredClone(c)
      return c
    },
  }
  const scope = {
    allowedIds: ['desktopgo.update', 'desktopgo.model'],
    operations: Object.values(caps).map(c => c.id),
    protectedIds: [],
  }
  const context = {
    scope,
    source: 'chat',
    callerId: 'user',
    mode: 'auto',
    authorizationVersion: 1,
    taskId: 't',
    sessionId: 's',
    baseline: 'b',
  }
  const controller = new AbortController()
  const request = { context, signal: controller.signal, callId: 'test', confirmation: null }
  const authority = {
    now: () => state.now,
    current: () =>
      state.grant
        ? success({
            scope,
            expiresAt: 1e6,
            callerId: 'user',
            version: 1,
            automaticOperations: scope.operations,
          })
        : refuse('denied'),
    consume: check => {
      if (state.approved !== JSON.stringify([check.capability.id, check.args, check.confirmation]))
        return refuse('denied')
      state.approved = null
      return success(null)
    },
  }
  const registry = createCapabilityRegistry(authority)
  const host = service.registerModelUpdateCapabilities(registry, authority, ports)
  const run = (kind, args = {}, req = request) =>
    registry.execute({ id: caps[kind].id, version: 1, args }, req)
  function approve(kind, args) {
    const diff = host.preview(kind, args, context).value
    const confirmation = {
      planId: 'p',
      revision: 1,
      risk: diff.risk,
      diffIds: [diff.id],
      targetIds: diff.targetIds,
    }
    state.approved = JSON.stringify([caps[kind].id, args, confirmation])
    return { ...request, confirmation }
  }
  async function change(kind = 'switch') {
    const snapshot =
      kind === 'switch'
        ? (await run('models')).value.snapshot
        : (await run('check')).value.release.snapshot
    return { snapshot, target: kind === 'switch' ? 'second' : '1.1.0' }
  }
  return { state, request, host, run, approve, change, controller, ports, status }
}

test('OPS-02 public version, notes and effective limits exclude private fields, untrusted ids and errors', async () => {
  const { run, state, ports } = fixture()
  const version = await run('version')
  assert.equal(version.value.current, '1.0.0')
  assert.equal(state.checks, 0)
  const check = await run('check')
  assert.match(check.value.release.notes, /Release/)
  const models = await run('models')
  assert.deepEqual(
    models.value.options.map(row => row.id),
    ['second']
  )
  assert.equal(models.value.options[0].contextWindow, 16000)
  assert.equal(models.value.options[0].outputLimit, 3000)
  assert.doesNotMatch(
    JSON.stringify([version, check, models]),
    /private|fakepriv|https|apiKey|customPrompt|baseUrl|internal-handle|candidateId/i
  )
  assert.equal((await run('models', { apiKey: 'privateKey' })).reason, 'invalid')
  ports.check = async () => {
    throw new Error('privateKey')
  }
  assert.deepEqual(await run('check'), refuse('failed'))
})

test('OPS-02 approvals are independent, not automatic, one-use and read back the exact change', async () => {
  const { run, approve, change, state } = fixture()
  const install = await change('install'),
    swap = await change()
  assert.equal((await run('switch', swap)).reason, 'confirmation-required')
  assert.equal((await run('install', install)).reason, 'confirmation-required')
  const approved = approve('switch', swap)
  assert.equal((await run('install', install, approved)).reason, 'conflict')
  assert.equal((await run('switch', { ...swap, target: 'other' }, approved)).reason, 'invalid')
  assert.equal((await run('switch', swap, approved)).value.current.id, 'second')
  assert.equal(state.installs, 0)
  assert.equal(state.config.apiKey, 'privateKey')
  assert.equal((await run('switch', swap, approved)).reason, 'expired')
  const once = approve('install', install)
  assert.equal((await run('install', install, once)).value.state, 'restart-required')
  assert.equal((await run('install', install, once)).reason, 'expired')
  assert.equal(state.installs, 1)
  assert.equal(state.checks, 1)
  assert.equal(state.saves, 1)
})

test('OPS-02 missing updater, latest version, disabled model and cancellation cannot write', async () => {
  const { run, change, host, status, state, approve } = fixture()
  status.configured = false
  assert.equal((await run('check')).value.configured, false)
  assert.equal(state.checks, 0)
  status.configured = true
  state.release = null
  assert.equal((await run('check')).value.release, null)
  const args = await change(),
    req = approve('switch', args)
  host.cancel(args.snapshot)
  assert.equal((await run('switch', args, req)).reason, 'expired')
  state.config.enabled = false
  assert.equal((await run('models')).value.snapshot, null)
  assert.equal(state.saves + state.installs, 0)
})

test('OPS-02 reject changed task, changed release/config, expiry, revoked grant and late abort', async () => {
  for (const cause of ['task', 'release', 'config', 'expired', 'revoked', 'abort']) {
    const { run, change, approve, state, ports, controller } = fixture()
    const kind = cause === 'release' ? 'install' : 'switch'
    const args = await change(kind),
      req = approve(kind, args)
    if (cause === 'task') req.context = { ...req.context, taskId: 'other' }
    if (cause === 'release') state.candidate.candidateId = 'another-package'
    if (cause === 'config') state.config.apiKey = 'changed'
    if (cause === 'expired') state.now += 301000
    if (cause === 'revoked' || cause === 'abort')
      ports.load = async () => {
        if (cause === 'revoked') state.grant = false
        else controller.abort()
        return state.config
      }
    assert.equal((await run(kind, args, req)).ok, false, cause)
    assert.equal(state.installs + state.saves, 0, cause)
  }
})

test('OPS-02 failed save after store mutation compensates, readback conflicts are not overwritten', async () => {
  for (const fault of ['throw', 'concurrent', 'unchanged', 'rollbackFailed']) {
    const { run, state, ports, approve, change } = fixture()
    const args = await change(),
      req = approve('switch', args)
    const save = ports.save
    ports.save = async c => {
      if (fault === 'unchanged') return c
      await save(c)
      if (fault === 'concurrent') {
        state.config.model = 'third'
        return c
      }
      if (state.saves === 1 || fault === 'rollbackFailed') throw new Error('privateKey')
      return c
    }
    const result = await run('switch', args, req)
    assert.equal(result.ok, false)
    assert.equal(
      result.partial.state,
      fault === 'throw' ? 'restored' : fault === 'unchanged' ? 'skipped' : 'manual'
    )
    assert.equal(state.config.model, fault === 'concurrent' ? 'third' : 'first')
    assert.doesNotMatch(JSON.stringify(result), /private/)
  }
})

test('OPS-02 overlapping check fails closed; an uncertain installation is not retried', async () => {
  const { run, change, approve, ports, state } = fixture()
  const args = await change('install'),
    req = approve('install', args)
  const entered = Promise.withResolvers(),
    finish = Promise.withResolvers()
  ports.install = async () => {
    state.installs++
    entered.resolve()
    await finish.promise
    throw new Error('privateKey')
  }
  const installing = run('install', args, req)
  await entered.promise
  assert.equal((await run('check')).reason, 'conflict')
  finish.resolve()
  assert.deepEqual(await installing, {
    ok: false,
    reason: 'partial',
    partial: { state: 'manual', settings: 'update' },
  })
  assert.equal((await run('install', args, req)).reason, 'expired')
  assert.equal(state.installs, 1)
})

test('OPS-02 a new page invalidates previous selections and limits the approved choices', async () => {
  const { run, state, change, approve } = fixture()
  state.config.modelOptions.push(...Array.from({ length: 10 }, (_, i) => `option-${i}`))
  const args = await change(),
    req = approve('switch', args)
  const page = (await run('models', { offset: 10 })).value
  assert.equal(page.next, null)
  assert.equal(page.options.length, 1)
  assert.equal((await run('switch', args, req)).reason, 'expired')
  assert.equal((await run('switch', { ...args, snapshot: page.snapshot }, req)).reason, 'invalid')
  assert.equal(state.saves, 0)
})

test('OPS-02 bilingual card escapes notes and shows a separate local confirmation for each operation', async () => {
  const { run } = fixture()
  const update = (await run('check')).value,
    models = (await run('models')).value
  for (const kind of ['switch', 'install']) {
    const pending = {
      kind,
      args:
        kind === 'switch'
          ? { snapshot: models.snapshot, target: 'second' }
          : { snapshot: update.release.snapshot, target: '1.1.0' },
    }
    const { ModelUpdateCard } = renderModule('./product/modelUpdate/ModelUpdateCard.tsx', {
      './messages': messages,
      './service': service,
      react: { ...react, useState: () => [pending, () => {}] },
    })
    for (const language of ['zh', 'en']) {
      const html = renderToStaticMarkup(
        createElement(ModelUpdateCard, { update, models, language })
      )
      const t = messages.modelUpdateMessages[language]
      assert.ok(html.includes(t[kind === 'switch' ? 'future' : 'restart']))
      assert.ok(!html.includes(t[kind === 'switch' ? 'restart' : 'future']))
      assert.match(html, /&lt;b&gt;news/)
      assert.doesNotMatch(html, /private|fakepriv/)
    }
  }
})
