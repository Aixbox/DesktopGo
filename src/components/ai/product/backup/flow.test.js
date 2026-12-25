import test from 'node:test'
import assert from 'node:assert/strict'
import { createCapabilityRegistry, refuse, success } from '../../contracts/index.ts'
import { backupOperations, backupTarget, createBackupFlow } from './flow.ts'
import { nativeBackupPort } from './native.ts'

const ref = { planId: 'p', revision: 2 }
const summary = { icons: 2, history: 4, importedFiles: 1, external: 1, legacy: false }
const secret = 'PRIVATE_SYNTHETIC_DATA'
const saved = {
  created: {
    path: secret,
    summary: { ...summary, time: secret, version: secret, credentials: secret },
  },
}
const gate = { ...ref, risk: 'L3', targetIds: [backupTarget], diffIds: ['backup'] }
const approvals = [{ ...ref, risk: 'L2', targetIds: ['layout'], diffIds: ['move'] }]

function setup(run = async () => saved, timeout = 10000) {
  const events = []
  const scope = {
    allowedIds: [backupTarget],
    operations: Object.values(backupOperations),
    protectedIds: [],
  }
  const context = {
    taskId: 'task',
    sessionId: 'session',
    source: 'chat',
    baseline: 'base',
    callerId: 'local',
    mode: 'collaborate',
    authorizationVersion: 2,
    scope,
  }
  const controller = new AbortController()
  const request = { context, confirmation: gate, signal: controller.signal, callId: 'test' }
  const authority = {
    now: () => 1,
    current: () => success({ callerId: 'local', version: 2, expiresAt: 2, scope }),
    consume: check => {
      events.push(check.capability.id)
      return success(null)
    },
  }
  const port = {
    ...nativeBackupPort(async (...args) => {
      events.push(args[0])
      return run(...args)
    }),
    inSettings: () => true,
    layouts: async mode =>
      mode === 'paged' ? [{ kind: 'auto', name: secret, thumbnail: secret }] : [],
    restoreStatus: async () => 'no-notice',
  }
  const flow = createBackupFlow(authority, port, timeout)
  const registry = createCapabilityRegistry(authority)
  flow.register(registry)
  const plans = {
    get: async () => success({ ...ref, context, state: 'preview' }),
    confirm: async (plan, req, approved, direction) => {
      assert.deepEqual(plan, ref)
      assert.equal(req.confirmation, null)
      assert.deepEqual(approved, approvals)
      assert.equal(direction, 'submit')
      events.push('confirm')
      return success({ state: 'applied' })
    },
  }
  const apply = (approval = gate) =>
    flow.confirmAfterBackup(plans, ref, request, approvals, approval)
  return { flow, port, authority, registry, request, controller, events, plans, apply }
}

test('OPS-01 L0: real counts only; no paths, raw layout, secrets or write tools', async () => {
  const { flow, registry, request, port, events } = setup()
  port.inSettings = () => false
  assert.deepEqual(
    registry.list().map(i => i.id),
    ['backup.status']
  )
  const call = { id: 'backup.status', version: 1, args: {} }
  const state = await registry.execute(call, request)
  assert.deepEqual(state.value.paged, { auto: 1, saved: 0 })
  assert.deepEqual(state.value.scroll, { auto: 0, saved: 0 })
  assert.equal(state.value.unavailableReason, 'settings-required')
  assert.equal(state.value.archivePresent, 'unknown')
  assert.equal(JSON.stringify(state).includes(secret), false)
  assert.deepEqual(await flow.verify('create', request), refuse('unavailable'))
  assert.deepEqual(
    await registry.execute({ ...call, args: { path: secret } }, request),
    refuse('invalid')
  )
  assert.deepEqual(
    await registry.execute({ ...call, id: 'backup.restore' }, request),
    refuse('unavailable')
  )
  port.layouts = async () => {
    throw Error(secret)
  }
  assert.equal((await flow.status()).paged, null)
  request.context.scope.protectedIds.push(backupTarget)
  assert.deepEqual(await registry.execute(call, request), refuse('protected'))
  assert.deepEqual(events, [])
})

test('OPS-01 fresh verified ZIP before W02, only aggregate recovery scope is retained', async () => {
  const { apply, flow, events } = setup()
  assert.equal((await apply()).value.state, 'applied')
  assert.deepEqual(events, ['backup.create', 'create', 'confirm'])
  const state = await flow.status()
  assert.deepEqual(state.lastVerified.scope, summary)
  assert.equal(JSON.stringify(state).includes(secret), false)
  assert.equal(state.archivePresent, 'unknown')
})

test('OPS-01 native preview is always cancelled; cannot stand in for new backup or restart', async () => {
  const { flow, request, events, apply } = setup(async action =>
    action === 'preview' ? { review: { id: secret, summary: saved.created.summary } } : null
  )
  assert.deepEqual(await flow.verify('preview', request), success(summary))
  assert.deepEqual(await flow.verify('restore', request), refuse('invalid'))
  assert.deepEqual(await apply(), refuse('cancelled'))
  assert.deepEqual(events, ['backup.verify', 'preview', 'cancel', 'backup.create', 'create'])
})

for (const [name, run, reason] of [
  ['cancelled', async () => null, 'cancelled'],
  [
    'busy',
    async () => {
      throw 'flush'
    },
    'conflict',
  ],
  [
    'verification error',
    async () => {
      throw 'corrupt'
    },
    'invalid',
  ],
  [
    'private native error',
    async () => {
      throw Error(secret)
    },
    'failed',
  ],
  [
    'malformed response',
    async () => ({ created: { path: secret, summary: { ...summary, icons: secret } } }),
    'failed',
  ],
  ['wrong operation', async () => ({ review: { id: secret, summary } }), 'failed'],
])
  test(`OPS-01 no submission: ${name}`, async () => {
    const { apply, events, flow } = setup(run)
    assert.deepEqual(await apply(), refuse(reason))
    assert.ok(!events.includes('confirm'))
    assert.equal((await flow.status()).lastVerified, null)
  })

for (const reason of ['cancelled', 'timeout'])
  test(`OPS-01 ${reason} ignores late success and rejects concurrent attempts`, async () => {
    let finish
    const { apply, controller, flow, events } = setup(
      () =>
        new Promise(resolve => {
          finish = resolve
        }),
      25
    )
    const first = apply()
    await Promise.resolve()
    assert.deepEqual(await apply(), refuse('conflict'))
    if (reason === 'cancelled') controller.abort()
    assert.deepEqual(await first, refuse(reason))
    assert.equal((await flow.status()).unavailableReason, 'busy')
    finish(saved)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(events, ['backup.create', 'create'])
    assert.equal((await flow.status()).lastVerified, null)
  })

test('OPS-01 separate approval, revision, caller scope and live revocation checks', async () => {
  const { flow, request, apply, authority, events } = setup()
  assert.deepEqual(await apply({ ...gate, revision: 1 }), refuse('conflict'))
  assert.deepEqual(
    await flow.verify('create', { ...request, confirmation: null }),
    refuse('confirmation-required')
  )
  authority.consume = () => refuse('denied')
  assert.deepEqual(await apply(), refuse('denied'))
  assert.deepEqual(events, [])
  authority.consume = () => {
    authority.current = () => refuse('expired')
    return success(null)
  }
  assert.deepEqual(await apply(), refuse('expired'))
  assert.deepEqual(events, ['create'])
})

test('OPS-01 W02 still owns post-backup conflicts and idempotency', async () => {
  const { apply, plans, events } = setup()
  plans.confirm = async () => refuse('conflict')
  assert.deepEqual(await apply(), refuse('conflict'))
  const read = plans.get
  plans.get = async () => success({ ...(await read()).value, state: 'applied' })
  assert.equal((await apply()).value.state, 'applied')
  assert.deepEqual(events, ['backup.create', 'create'])
})
