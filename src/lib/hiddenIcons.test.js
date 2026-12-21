import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createHiddenAccess,
  HIDDEN_ENTRY,
  HIDDEN_PATH,
  HIDDEN_ENTRY_LOCK,
  withHiddenEntry,
} from './hiddenIcons.ts'
import { isHiddenEntryAppearance } from './hiddenEntryAppearance.ts'
import { filterIconManagerItems } from './iconManager.ts'
import { hydrateLayout, serializeItems } from '../components/icon-grid/services/layoutStore.ts'
import { normalizeOuterSlots } from '../components/icon-grid/domain/slots.ts'
import {
  moveScrollGroupItem,
  normalizeScrollGroups,
} from '../components/icon-grid/scroll/scrollGroupLayout.ts'

const icons = [
  { id: 'a', name: 'regular', path: 'public', hidden: false },
  { id: 'b', name: 'private', path: 'legacy', hidden: true },
]
const targets = [{ id: 'a' }, { id: 'b' }]
const tick = () => new Promise(resolve => setImmediate(resolve))

const pin = '000123'
const other = '000124'
const credentials = { password: pin, confirmation: pin }
const invalidPins = [
  '',
  ' ',
  '12345',
  '1234567',
  ' 12345',
  '123 45',
  '123456\n',
  '１２３４５６',
  '12x456',
  123456,
]

function harness(configured = true) {
  let stored = pin
  const commands = []
  const flow = createHiddenAccess(async (name, args) => {
    commands.push(name)
    if (name === 'hidden_password_configured') return configured
    if (name === 'set_hidden_password') {
      if (configured && args.current !== stored) throw new Error('hidden_password_invalid')
      stored = args.password
      configured = true
      flow.passwordChanged()
    }
    if (name === 'hide_icons' && !configured) return Promise.reject('hidden_password_required')
    if (name === 'unlock_hidden_icons') {
      if (args.password !== stored) throw new Error('hidden_password_invalid')
      return 'grant'
    }
    if (name === 'get_icon_manager_items') return icons
    if (name === 'unhide_icons') assert.equal(args.access, 'grant')
    return args?.targets?.length
  })
  const unsubscribe = flow.subscribe(() => {})
  return { flow, commands, unsubscribe }
}

test('setup confirms matching passwords and retries the exact hide only after saving', async () => {
  const { flow, commands } = harness(false)
  const pending = flow.mutate('hide', targets)
  await tick()
  assert.equal(flow.snapshot().prompt, 'setupHide')
  for (const password of invalidPins) {
    await assert.rejects(flow.submit({ password, confirmation: password }), /format/)
  }
  await assert.rejects(flow.submit({ password: pin, confirmation: other }), /mismatch/)
  assert.deepEqual(commands, ['hide_icons'])
  await flow.submit(credentials)
  assert.equal(await pending, 2)
  assert.deepEqual(commands, ['hide_icons', 'set_hidden_password', 'hide_icons'])
  assert.deepEqual(flow.snapshot(), { configured: true })
  await flow.request('manage')
  assert.equal(flow.snapshot().prompt, 'change')
  await assert.rejects(flow.submit({ ...credentials, current: other }), /invalid/)
  assert.equal(flow.snapshot().access, undefined)
  await flow.submit({ password: other, confirmation: other, current: pin })
  assert.deepEqual(flow.snapshot(), { configured: true })
})

test('only complete ASCII PINs reach setup, change, confirmation and verification IPC', async () => {
  for (const [intent, configured] of [
    ['manage', false],
    ['manage', true],
    ['open', true],
    ['undo', true],
  ]) {
    const { flow, commands } = harness(configured)
    const pending = flow.request(intent)
    await tick()
    for (const value of invalidPins) {
      await assert.rejects(
        flow.submit({ password: value, confirmation: value, current: pin }),
        /format/
      )
      if (intent === 'manage') {
        await assert.rejects(
          flow.submit({ password: pin, confirmation: value, current: pin }),
          /format/
        )
        if (configured)
          await assert.rejects(flow.submit({ ...credentials, current: value }), /format/)
      }
    }
    assert.deepEqual(commands, ['hidden_password_configured'])
    flow.lock()
    assert.equal(await pending, null)
  }
})

test('changing a PIN requires the current PIN and a fresh unlock with the new one', async () => {
  const { flow } = harness()
  await flow.request('manage')
  await assert.rejects(flow.submit({ password: other, confirmation: other }), /format/)
  await flow.submit({ current: pin, password: other, confirmation: other })
  assert.deepEqual(flow.snapshot(), { configured: true })
  await flow.request('open')
  await assert.rejects(flow.submit({ password: pin }), /invalid/)
  await flow.submit({ password: other })
  assert.equal(flow.snapshot().access, 'grant')
})

test('a password change cancels verification in flight and revokes a late grant', async () => {
  const grant = Promise.withResolvers()
  const locks = []
  const flow = createHiddenAccess(async (name, args) => {
    if (name === 'hidden_password_configured') return true
    if (name === 'unlock_hidden_icons') return grant.promise
    if (name === 'lock_hidden_icons') locks.push(args.access)
  })
  await flow.request('open')
  const verification = flow.submit({ password: pin })
  flow.passwordChanged()
  grant.resolve('late')
  await verification
  assert.deepEqual(flow.snapshot(), { configured: true })
  assert.deepEqual(locks, [undefined, 'late'])
})

test('blur during undo verification cancels the action even if the PIN is accepted later', async () => {
  const grant = Promise.withResolvers()
  const commands = []
  const flow = createHiddenAccess(async name => {
    commands.push(name)
    if (name === 'hidden_password_configured') return true
    if (name === 'unlock_hidden_icons') return grant.promise
  })
  flow.subscribe(() => {})
  const pending = flow.mutate('unhide', targets)
  await tick()
  const submission = flow.submit({ password: pin })
  flow.onBlur()
  grant.resolve('late')
  await submission
  assert.equal(await pending, null)
  assert.deepEqual(flow.snapshot(), { configured: true })
  assert.ok(!commands.includes('unhide_icons'))
})

test('legacy hidden rows, all, and path searches stay separate even with a mixed IPC response', async () => {
  const { flow } = harness(false)
  assert.deepEqual(await flow.list(), [icons[0]])
  for (const visibilityFilter of ['all', 'visible']) {
    for (const searchKeyword of ['legacy', 'private']) {
      assert.deepEqual(filterIconManagerItems(icons, { visibilityFilter, searchKeyword }), [])
    }
  }
  await flow.request('open')
  assert.equal(flow.snapshot().prompt, 'setup')
  await flow.submit(credentials)
  assert.equal(flow.snapshot().access, undefined)
  await flow.request('open')
  await assert.rejects(flow.submit({ password: other }), /invalid/)
  assert.equal(flow.snapshot().access, undefined)
  await flow.submit({ password: pin })
  assert.deepEqual(await flow.list(flow.snapshot().access), [icons[1]])
  flow.passwordChanged()
  assert.deepEqual(flow.snapshot(), { configured: true })
})

test('cancel, panel exit and window hide invalidate verification in flight and revoke late success', async () => {
  const { promise, resolve } = Promise.withResolvers()
  const locks = []
  const flow = createHiddenAccess(async (name, args) => {
    if (name === 'hidden_password_configured') return true
    if (name === 'unlock_hidden_icons') return promise
    if (name === 'lock_hidden_icons') locks.push(args.access)
  })
  await flow.request('open')
  const verify = flow.submit({ password: pin })
  flow.lock()
  await flow.request('open')
  resolve('late')
  await verify
  assert.deepEqual(locks, [undefined, 'late'])
  assert.equal(flow.snapshot().prompt, 'unlock')
  assert.equal(flow.snapshot().access, undefined)
})

test('undo hide requires a fresh password and never opens the hidden list', async () => {
  const { flow, commands, unsubscribe } = harness()
  const cancel = flow.mutate('unhide', targets)
  await tick()
  assert.equal(flow.snapshot().prompt, 'undo')
  flow.lock()
  assert.equal(await cancel, null)
  assert.ok(!commands.includes('unhide_icons'))
  const confirm = flow.mutate('unhide', targets)
  await tick()
  await flow.submit({ password: pin })
  assert.equal(await confirm, 2)
  assert.deepEqual(commands.slice(-3), ['unlock_hidden_icons', 'unhide_icons', 'lock_hidden_icons'])
  assert.equal(flow.snapshot().access, undefined)
  unsubscribe()
  assert.equal(await flow.mutate('unhide', targets), null)
  assert.equal(flow.snapshot().prompt, undefined)
})

test('picker blur is temporary through selection and cancellation, then a real blur locks', async () => {
  const { flow, commands } = harness()
  await flow.request('open')
  await flow.submit({ password: pin })
  for (const selection of ['custom.png', null]) {
    const pick = async () => {
      flow.onBlur()
      assert.equal(flow.snapshot().access, 'grant')
      return selection
    }
    assert.equal(await flow.pickFile('grant', pick, async () => true), selection)
    assert.equal(flow.snapshot().access, 'grant')
  }
  flow.onBlur()
  assert.equal(commands.at(-1), 'lock_hidden_icons')
  assert.equal(flow.snapshot().access, undefined)
  await assert.rejects(flow.pickFile('grant', assert.fail, assert.fail), /locked/)
})

test('picker completion cannot revive access after loss of focus, lock or password change', async () => {
  for (const end of ['blur', 'lock', 'passwordChanged']) {
    const { flow } = harness()
    await flow.request('open')
    await flow.submit({ password: pin })
    const picker = Promise.withResolvers()
    const picked = flow.pickFile(
      'grant',
      () => picker.promise,
      async () => end !== 'blur'
    )
    flow.onBlur()
    if (end !== 'blur') flow[end]()
    picker.resolve('custom.png')
    await assert.rejects(picked, /locked/)
    assert.equal(flow.snapshot().access, undefined)
  }
})

test('appearance overrides only change the virtual label and artwork, with localized defaults', () => {
  const image = 'data:image/png;base64,AAAA'
  const [entry] = withHiddenEntry([], '隐藏图标', {
    name: 'Vault',
    image,
    id: 'other',
    path: 'other',
  })
  assert.equal(entry.name, 'Vault')
  assert.equal(entry.icon_base64, image)
  assert.equal(entry.id, HIDDEN_ENTRY)
  assert.equal(entry.path, HIDDEN_PATH)
  assert.equal(entry.hiddenEntry, true)
  assert.equal(withHiddenEntry([], 'Hidden icons', { image })[0].name, 'Hidden icons')
  assert.equal(withHiddenEntry([], '隐藏图标', { name: 'Vault' })[0].icon_base64, HIDDEN_ENTRY_LOCK)
  assert.equal(
    isHiddenEntryAppearance({ name: 'Vault', image, text: '保密', color: 'ocean' }),
    true
  )
  for (const value of [
    null,
    [],
    { name: 1 },
    { image: 'https://example.com' },
    { artwork: 'file:///private' },
  ]) {
    assert.equal(isHiddenEntryAppearance(value), false)
  }
})

test('one preview-free entry survives paged placement, group drag and layout hydration', () => {
  const visible = [icons[0]]
  const entries = withHiddenEntry(visible, 'Hidden icons')
  assert.equal(withHiddenEntry(entries, 'Hidden icons'), entries)
  assert.equal(visible.length, 1)
  const { items } = hydrateLayout(entries, null)
  const keys = items.map(item => item.key)
  assert.deepEqual(keys, ['a', HIDDEN_ENTRY])
  const slots = normalizeOuterSlots([null, 'a', null, HIDDEN_ENTRY, HIDDEN_ENTRY], keys, 2)
  const groups = normalizeScrollGroups({
    groups: ['one', 'two'].map(id => ({
      id,
      name: id,
      icon: 'grid',
      itemIds: id === 'one' ? keys : [],
    })),
    outerItemIds: keys,
    hasExplicitItems: true,
    defaultName: String,
  })
  const scrollGroups = moveScrollGroupItem(groups, HIDDEN_ENTRY, 'two')
  const raw = JSON.stringify({ items: serializeItems(items), slots, scrollGroups, dockKeys: [] })
  assert.doesNotMatch(raw, /private|legacy|data:image|desktopgo:\/\//)
  const renamed = withHiddenEntry(visible, 'Hidden icons', { name: 'Renamed' })
  const restored = hydrateLayout(renamed, JSON.parse(raw))
  assert.equal(restored.items[1].icon.name, 'Renamed')
  assert.equal(restored.layout.slots[3], HIDDEN_ENTRY)
  assert.equal(restored.layout.slots.filter(id => id === HIDDEN_ENTRY).length, 1)
  assert.deepEqual(
    restored.layout.scrollGroups.map(group => group.itemIds),
    [['a'], [HIDDEN_ENTRY]]
  )
  assert.equal(restored.items[1].kind, 'icon')
  assert.equal(restored.items[1].children, undefined)
})
