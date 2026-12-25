import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { createPlanCoordinator } from '../../plans/index.ts'
import { createCapabilityRegistry, success, refuse } from '../../contracts/index.ts'
import { F1 } from '../../contracts/tests/fixtures.ts'

registerHooks({
  resolve(name, context, next) {
    if (name === '@/lib/i18n')
      return { url: 'data:text/javascript,export const translate=s=>s', shortCircuit: true }
    return next(name, context)
  },
})
const { registerSearchCapabilities, searchCapabilities } = await import('./register.ts')
const { DEFAULT_SEARCH_SETTINGS } = await import('../../../../lib/search/settings.ts')
const { preferenceKeys } = await import('./options.ts')
const local = 'search.local'
const request = {
  keyword: 'Editor',
  filters: ['executables', 'folders'],
  sortBy: 'name_asc',
  matchCase: true,
  maxResultsPerPage: 10,
}
function item(folder, name = 'Editor.exe') {
  return {
    name,
    path: `C:\\${folder}\\${name}`,
    parent: folder,
    isFile: true,
    isFolder: false,
    runCount: 0,
  }
}
function setup(t, native = false) {
  const scope = {
    allowedIds: [local, ...preferenceKeys.map(k => `search.${k}`)],
    protectedIds: [],
    operations: Object.values(searchCapabilities).map(c => c.id),
  }
  const context = { ...F1.first.plan.context, scope, mode: 'collaborate', source: 'chat' }
  const controller = new AbortController()
  const r = { context, callId: 'attempt', signal: controller.signal, confirmation: null }
  const settings = structuredClone(DEFAULT_SEARCH_SETTINGS)
  const state = {
    settings,
    queries: [],
    votes: [],
    opened: [],
    writes: [],
    items: [item('One'), item('Two'), item('Hidden'), item('Other', 'run.cmd')],
    version: 'a',
    grant: true,
    approve: true,
    controller,
  }
  const authority = {
    now: () => 10,
    current: () =>
      state.grant
        ? success({
            callerId: context.callerId,
            version: context.authorizationVersion,
            expiresAt: 20,
            scope,
          })
        : refuse('denied'),
    consume: () => (state.approve ? success(null) : refuse('denied')),
  }
  const registry = createCapabilityRegistry(authority)
  const service = {
    preferences: async () => ({
      settings: structuredClone(settings),
      migrationPending: false,
      expected: k => settings[k],
    }),
    async page(query, approval) {
      state.queries.push(query)
      if (state.offline) throw new Error('C:\\private')
      return {
        version: state.version,
        identities: state.items.map(h => h.path),
        challenge: approval ? 'challenge' : null,
        page: {
          items: structuredClone(state.items),
          offset: query.offset,
          limit: query.limit,
          provider: 'installed',
          runtimeState: 'installed_ready',
          hasMore: false,
        },
      }
    },
    async cancel() {
      state.cancelled = true
    },
    async open(query, index, nonce) {
      if (nonce === 'challenge') {
        state.votes.push(index)
        state.onVote?.()
        if (state.reject) throw 'denied'
        return 'native-approval'
      }
      assert.equal(nonce, 'native-approval')
      if (state.openFailure) throw new Error('sensitive')
      state.opened.push(state.items[index].path)
      return null
    },
    async commit(changes) {
      if (state.race) throw 'conflict'
      state.writes.push(changes)
      for (const c of changes) {
        assert.equal(settings[c.key], c.expected)
        settings[c.key] = c.value
      }
    },
  }
  const module = registerSearchCapabilities(
    registry,
    { authority, visible: h => h.parent !== 'Hidden', show: view => (state.view = view) },
    native ? undefined : service
  )
  t.after(() => module.dispose())
  let journal = { version: 1, revision: 0, records: [] }
  const storage = {
    read: async () => structuredClone(journal),
    write: async next => {
      journal = structuredClone(next)
    },
  }
  const coordinator = () =>
    createPlanCoordinator(
      { authority, resolve: module.resolve, actions: module.actions },
      { storage }
    )
  const run = (id, args) => registry.execute({ id, version: 1, args }, r)
  const plans = coordinator()
  async function choose(i) {
    const row = state.view.rows[i]
    const choice = module.choose(state.view.pageId, row.id, context)
    assert.equal(choice.ok, true)
    scope.allowedIds.push(row.id)
    const plan = await plans.create(context, { changes: [choice.value] })
    assert.equal(plan.ok, true, JSON.stringify(plan))
    return plan.value
  }
  return Object.assign(state, {
    context,
    run,
    module,
    plans,
    choose,
    r,
    coordinator,
    confirm: p => plans.confirm(p, r, p.confirmations),
  })
}

test('APP-01 temporary multi-filter read is local, bounded, private and never launches', async t => {
  const s = setup(t)
  const result = await s.run(local, request)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.value.count, 3)
  assert.doesNotMatch(JSON.stringify(result), /Editor|One|Hidden|C:/)
  assert.deepEqual(s.queries, [
    {
      keyword: '<exe:|folder:> Editor',
      matchCase: true,
      matchPath: false,
      wholeWord: false,
      regex: false,
      sort: 'name_asc',
      offset: 0,
      limit: 10,
    },
  ])
  assert.equal(s.view.rows[0].ambiguous, true)
  assert.equal(s.view.rows[1].ambiguous, true)
  assert.equal(s.module.choose(s.view.pageId, 'Editor.exe', s.context).ok, false)
  assert.equal(s.module.choose(s.view.pageId, s.view.rows[2].id, s.context).ok, false)
  for (const bad of [
    { command: 'cmd' },
    { path: 'C:\\bad' },
    { filters: ['all', 'folders'] },
    { maxResultsPerPage: 500 },
    { filters: ['web'] },
    { keyword: 'file:foo' },
  ])
    assert.equal((await s.run(local, { ...request, ...bad })).ok, false)
  for (const bad of [
    { autoStartRuntime: true },
    { bestMatchFolders: [] },
    { maxResultsPerPage: 1 },
    { sortBy: 'abcd' },
    {},
  ])
    assert.equal((await s.run('search.plan', bad)).ok, false)
  assert.equal((await s.run('search.open', { index: 1 })).reason, 'unavailable')
  assert.deepEqual([s.writes, s.votes, s.opened], [[], [], []])
})

test('APP-01 real settings reader and local IPC never migrate, record history or start Everything', async t => {
  globalThis.window = globalThis
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  const calls = []
  mockIPC((cmd, args) => {
    calls.push(cmd)
    if (cmd === 'get_layout_payloads' || cmd === 'get_default_launcher_folders') return []
    if (cmd === 'search_local_page')
      return {
        page: { ...args.query, items: [], runtimeState: 'installed_ready', provider: 'installed' },
        version: 'a',
        identities: [],
      }
    throw new Error('unexpected side effect')
  })
  const s = setup(t, true)
  assert.equal((await s.run(local, request)).value.count, 0)
  assert.deepEqual(calls, [
    'get_layout_payloads',
    'get_default_launcher_folders',
    'search_local_page',
  ])
})

test('APP-01 only the selected duplicate opens after separate plan and native approval, once', async t => {
  const s = setup(t)
  await s.run(local, request)
  const p = await s.choose(1)
  assert.doesNotMatch(JSON.stringify(p), /Editor|One|Two|C:/)
  assert.equal((await s.plans.submit(p, s.r)).reason, 'confirmation-required')
  assert.deepEqual(s.votes, [])
  const result = await s.confirm(p)
  assert.equal(result.value?.state, 'applied', JSON.stringify(result))
  await s.confirm(p)
  assert.deepEqual(s.votes, [1])
  assert.deepEqual(s.opened, ['C:\\Two\\Editor.exe'])
  assert.deepEqual(s.writes, [])
})
for (const variant of [
  'reordered',
  'replaced',
  'rejected',
  'revoked',
  'native-refusal',
  'late-change',
  'launch-failed',
  'cancelled',
  'other-caller',
])
  test(`APP-01 stops on ${variant}`, async t => {
    const s = setup(t)
    await s.run(local, request)
    const p = await s.choose(0)
    if (variant === 'reordered') s.items.reverse()
    if (variant === 'replaced') s.version = 'b'
    if (variant === 'rejected') s.approve = false
    if (variant === 'revoked') s.onVote = () => (s.grant = false)
    if (variant === 'native-refusal') s.reject = true
    if (variant === 'late-change') s.onVote = () => s.items.reverse()
    if (variant === 'launch-failed') s.openFailure = true
    if (variant === 'cancelled') s.controller.abort()
    if (variant === 'other-caller') s.r.context = { ...s.context, callerId: 'other' }
    const result = await s.confirm(p)
    assert.equal(result.ok, false, JSON.stringify(result))
    assert.doesNotMatch(JSON.stringify(result), /sensitive|C:/)
    assert.deepEqual(s.opened, [])
    if (variant === 'revoked' || variant === 'late-change') assert.equal(s.cancelled, true)
  })
test('APP-01 service errors are redacted and stale views discarded', async t => {
  const s = setup(t)
  await s.run(local, request)
  s.offline = true
  assert.deepEqual(await s.run(local, request), refuse('unavailable'))
  assert.equal(s.view, null)
})
test('APP-01 permanent preferences approved as one W02 action with restart undo and no unrelated overwrites', async t => {
  const s = setup(t)
  const draft = await s.run('search.plan', {
    matchPath: true,
    sortBy: 'path_desc',
    maxResultsPerPage: 20,
  })
  const p = (await s.plans.create(s.context, draft.value)).value
  assert.equal((await s.plans.submit(p, s.r)).reason, 'confirmation-required')
  assert.deepEqual(s.writes, [])
  const applied = await s.confirm(p)
  assert.equal(applied.value?.state, 'applied', JSON.stringify(applied))
  assert.equal(s.settings.sortBy, 'path_desc')
  assert.equal(s.writes.length, 1)
  s.settings.openOnEnter = false
  const undone = await s.coordinator().confirm(p, s.r, p.confirmations, 'undo')
  assert.equal(undone.value?.state, 'undone', JSON.stringify(undone))
  assert.equal(s.settings.matchPath, false)
  assert.equal(s.settings.openOnEnter, false)
})
for (const variant of ['changed', 'denied', 'race'])
  test(`APP-01 permanent update fails closed: ${variant}`, async t => {
    const s = setup(t)
    const draft = await s.run('search.plan', { matchCase: true })
    const p = (await s.plans.create(s.context, draft.value)).value
    if (variant === 'changed') s.settings.matchCase = true
    if (variant === 'denied') s.approve = false
    if (variant === 'race') s.race = true
    assert.equal((await s.confirm(p)).ok, false)
    assert.deepEqual(s.writes, [])
  })
