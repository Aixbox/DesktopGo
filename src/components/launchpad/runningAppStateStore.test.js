import assert from 'node:assert/strict'
import test from 'node:test'
import { createRunningAppStateStore } from './runningAppStateStore.ts'

const entry = id => ({ id, path: `C:\\Apps\\${id}.exe`, target_path: '' })

test('a foreground change and exit notify only affected icon IDs', () => {
  const store = createRunningAppStateStore()
  store.setApps(['active', 'next', 'other'].map(entry))
  store.applySnapshot({ active: 'foreground', next: 'background', other: 'background' })
  const notifications = []
  const subscribe = id => store.subscribe(id, () => notifications.push([id, store.get(id)]))
  subscribe('active')
  subscribe('next')
  subscribe('other')
  store.applySnapshot({ next: 'foreground', other: 'background' })
  assert.deepEqual(notifications, [
    ['next', 'foreground'],
    ['active', undefined],
  ])
  store.applySnapshot({ other: 'background', next: 'foreground' })
  assert.equal(notifications.length, 2)
  store.applySnapshot({ next: 'background', other: 'background' })
  assert.deepEqual(notifications.at(-1), ['next', 'background'])
})

test('an empty scan is reversible, and a second successful empty scan clears the last bar', () => {
  const store = createRunningAppStateStore()
  store.setApps([entry('app')])
  store.applySnapshot({ app: 'foreground' })
  const notifications = []
  store.subscribe('app', () => notifications.push(store.get('app')))
  store.applySnapshot({})
  store.applySnapshot(null)
  store.applySnapshot({ app: 'foreground' })
  assert.equal(store.get('app'), 'foreground')
  assert.deepEqual(notifications, [])
  store.applySnapshot({})
  assert.equal(store.get('app'), 'foreground')
  store.applySnapshot({})
  assert.deepEqual(notifications, [undefined])
})

test('catalog refresh retains matching identities and removes only deleted or retargeted entries', () => {
  const store = createRunningAppStateStore()
  store.setApps(['retargeted', 'stable', 'removed'].map(entry))
  store.applySnapshot({ retargeted: 'foreground', stable: 'background', removed: 'background' })
  const notifications = []
  for (const id of ['retargeted', 'stable', 'removed']) {
    store.subscribe(id, () => notifications.push(id))
  }
  store.setApps([entry('stable'), { ...entry('retargeted'), target_path: 'C:\\New.exe' }])
  assert.equal(store.get('stable'), 'background')
  assert.deepEqual(notifications, ['retargeted', 'removed'])
  store.applySnapshot({ removed: 'foreground', stable: 'background' })
  assert.equal(store.get('removed'), undefined)
  assert.deepEqual(notifications, ['retargeted', 'removed'])
})
