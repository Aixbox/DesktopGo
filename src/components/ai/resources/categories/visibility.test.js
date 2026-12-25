import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.js'
import { planSettings, settingDefaults } from '../../settings/index.ts'
import { createHiddenAccess } from '../../../../lib/hiddenIcons.ts'

test('SET-02: display settings do not grant a content operation or expose personal artwork', async () => {
  const f = fixture()
  const snapshot = {
    baseline: 'b',
    revision: 1,
    saved: { ...settingDefaults, hiddenIconsEntryAppearance: { name: 'secret title' } },
  }
  const result = planSettings(snapshot, [{ op: 'set', key: 'showHiddenIconsEntry', value: true }])
  assert.deepEqual(result.value.separateConfirmations, ['setting:showHiddenIconsEntry'])
  assert.equal(JSON.stringify(result).includes('secret title'), false)
  assert.equal(
    planSettings(snapshot, [{ op: 'reset', key: 'hiddenIconsEntryAppearance' }]).ok,
    false
  )
  f.context.scope.operations = ['settings.plan']
  f.auth.access = 'verified'
  assert.equal((await f.service.visibility('secret', false, f.context)).reason, 'denied')
  assert.deepEqual(f.calls, [])
})

test('RES-03: no access means no hidden listing, including lookup by ID; model gets only picker instructions', async () => {
  const f = fixture()
  for (const [id, hide] of [
    ['steam', true],
    ['secret', false],
  ])
    assert.equal((await f.service.visibility(id, hide, f.context)).reason, 'protected')
  assert.deepEqual(f.calls, [])
  assert.equal((await f.run({ ids: ['secret'] }, 'resources.categories.query')).reason, 'protected')
  assert.equal(
    (await f.run({ op: 'unhide', id: 'secret' }, 'resources.visibility.request')).reason,
    'invalid'
  )
  const response = await f.run({ op: 'unhide' }, 'resources.visibility.request')
  assert.deepEqual(response.value, { op: 'unhide', next: 'verify-and-select-locally' })
  assert.equal(f.calls.includes('private'), false)
})

test('RES-03: real PIN flow, per-action W02 L4 confirmation and lock on blur, visibility undo', async () => {
  const f = fixture()
  const access = createHiddenAccess(async cmd => {
    if (cmd === 'hidden_password_configured') return true
    if (cmd === 'unlock_hidden_icons') return 'synthetic-access'
    if (cmd === 'lock_hidden_icons') return
    throw Error('unexpected IPC')
  })
  f.ports.access = access.snapshot
  const verify = async () => {
    await access.request('open')
    assert.equal(access.snapshot().prompt, 'unlock')
    await access.submit({ password: '123456' })
  }
  await verify()
  const p = await f.create(await f.service.visibility('secret', false, f.context))
  assert.equal(p.confirmations[0].risk, 'L4')
  assert.equal(JSON.stringify(p).includes('Synthetic Private'), false)
  assert.equal(JSON.stringify(p).includes('synthetic-access'), false)
  assert.equal((await f.open().submit(p, f.request)).reason, 'confirmation-required')
  access.onBlur()
  assert.equal((await f.confirm(p)).reason, 'protected')
  assert.equal(f.calls.includes('visibility'), false)
  await verify()
  assert.equal((await f.confirm(p)).value?.state, 'applied')
  assert.equal(f.icons[2].hidden, false)
  access.lock()
  assert.equal((await f.confirm(p, 'undo')).reason, 'protected')
  await verify()
  assert.equal((await f.confirm(p, 'undo')).value?.state, 'undone')
  assert.equal(f.icons[2].hidden, true)
})

test('RES-03: late native list after lock and revoked approval before write fail closed', async () => {
  const f = fixture()
  f.auth.access = 'token'
  const list = f.ports.list
  f.ports.list = async token => {
    const rows = await list(token)
    f.auth.access = undefined
    return rows
  }
  assert.equal((await f.service.visibility('secret', false, f.context)).reason, 'protected')
  f.ports.list = list
  f.auth.access = 'new-token'
  const p = await f.create(await f.service.visibility('steam', true, f.context))
  f.authority.consume = () => ({ ok: false, reason: 'denied' })
  assert.equal((await f.confirm(p)).reason, 'denied')
  assert.equal(f.icons[0].hidden, false)
})
