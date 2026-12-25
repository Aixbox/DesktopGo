import assert from 'node:assert/strict'
import { createCapabilityRegistry, success } from '../../contracts/index.ts'
import { createPlanCoordinator } from '../../plans/index.ts'
import { createWebSettings, createWebTask, defaults, operation } from '../../web/index.ts'
import { createCategoryService, registerCategoryCapabilities, CATEGORY_TABLE } from './index.ts'
export function fixture() {
  const data = new Map(),
    calls = [],
    state = { entries: [], deletedBuiltinNames: [], labels: [], revision: 0 },
    icons = [
      ['steam', 'Steam'],
      ['db', 'DBeaver'],
      ['secret', 'Synthetic Private'],
    ].map(([id, name]) => ({ id, name, item_type: 'shortcut', hidden: id === 'secret' }))
  const storage = {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, v),
    removeItem: k => data.delete(k),
  }
  const auth = { access: undefined }
  const ports = {
    storage,
    exclusive: fn => fn(),
    access: () => auth,
    list: async access => {
      calls.push(access ? 'private' : 'public')
      return icons.filter(i => i.hidden === !!access)
    },
    visibility: async (id, hide) => {
      calls.push('visibility')
      icons.find(i => i.id === id).hidden = hide
      return 1
    },
    read: async () => structuredClone(state),
    builtins: async () => [{ name: 'Steam', category: '游戏' }],
    write: async next => {
      assert.equal(next.revision, state.revision)
      Object.assign(state, structuredClone(next), { revision: state.revision + 1 })
      calls.push('write')
    },
  }
  const web = createWebSettings(
    storage,
    {
      search: async () => {
        calls.push('search')
        throw Error('unexpected network')
      },
      status: async () => ({ verified: true, keyConfigured: true }),
    },
    { load: ports.read, builtins: ports.builtins }
  )
  web.configure('public-auto', defaults, '')
  ports.invalidate = name => {
    calls.push('invalidate:' + name)
    web.invalidate(name)
  }
  const context = {
    callerId: 'local',
    source: 'chat',
    sessionId: 's',
    taskId: 't',
    authorizationVersion: 1,
    mode: 'collaborate',
    baseline: 'b',
    layoutMode: 'paged',
    containerId: null,
    selectedIds: [],
    locked: false,
    scope: {
      operations: [
        operation,
        'resources.categories.query',
        'resources.categories.plan',
        'resources.categories.edit',
        'resources.visibility.request',
        'resources.visibility.edit',
      ],
      allowedIds: [CATEGORY_TABLE, 'steam', 'db', 'secret', 'resources.visibility.picker'],
      protectedIds: [],
    },
  }
  const request = {
    context,
    signal: new AbortController().signal,
    callId: 'test',
    confirmation: null,
  }
  const authority = {
    current: () => success({ callerId: 'local', version: 1, scope: context.scope, expiresAt: 10 }),
    consume: () => {
      calls.push('approve')
      return success(null)
    },
    now: () => 1,
  }
  const service = createCategoryService(authority, ports)
  const registry = createCapabilityRegistry(authority)
  registerCategoryCapabilities(registry, service)
  let journal = { version: 1, revision: 0, records: [] }
  const open = () =>
    createPlanCoordinator(
      { authority, ...createCategoryService(authority, ports) },
      {
        storage: {
          read: async () => structuredClone(journal),
          write: async (next, expected) => {
            assert.equal(expected, journal.revision)
            journal = next
          },
        },
      }
    )
  const run = (args, id = 'resources.categories.plan') =>
    registry.execute({ id, version: 1, args }, request)
  const create = async result => {
    assert.equal(result.ok, true, JSON.stringify(result))
    const r = await open().create(context, { changes: [result.value] })
    assert.ok(r.ok, JSON.stringify(r))
    return r.value
  }
  const confirm = async (plan, direction = 'submit') =>
    open().confirm(plan, request, plan.confirmations, direction)
  const apply = async args => {
    const plan = await create(await run(args))
    const result = await confirm(plan)
    assert.equal(result.value?.state, 'applied', JSON.stringify(result))
    return plan
  }
  const evidence = async () => {
    const task = await createWebTask(web, {
      context,
      signal: request.signal,
      current: () => true,
      usage: { record: async () => success(null) },
      purpose: 'organize',
      noWeb: false,
      sessionRef: 'anon',
      items: icons
        .filter(i => !i.hidden)
        .map(({ id, name }) => ({ objectId: id, name, visibility: 'public-app' })),
      categories: [
        { id: 'games', name: '游戏', destinationId: null },
        { id: 'other', name: '其他', destinationId: null },
      ],
    })
    return { evidence: task.evidence(), queries: task.consent().queries }
  }
  return {
    context,
    request,
    service,
    ports,
    state,
    icons,
    auth,
    calls,
    run,
    apply,
    open,
    create,
    confirm,
    evidence,
    data,
    authority,
  }
}
