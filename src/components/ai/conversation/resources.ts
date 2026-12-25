import { int, obj, opt } from '@earendil-works/pi-schema'
import { emitTo } from '@tauri-apps/api/event'
import { LAUNCHPAD_LAYOUT_RESET_EVENT } from '../../icon-grid/services/layoutStore'
import {
  refuse,
  success,
  type Authority,
  type CapabilityCall,
  type ChangePlan,
  type ExecutionRequest,
  type OperationContext,
  type Result,
} from '../contracts/index'
import type { ActionDiff, PlanHost } from '../plans/index'
import { ensure, guarded, unwrap } from '../plans/journal'
import { equal } from '../plans/layout'
import { createCategoryService, registerCategoryCapabilities } from '../resources/categories/index'
import { createEntryManager } from '../resources/entries/manager'
import { createEntryConfirmation } from '../resources/entries/review'
import {
  registerLibraryCapabilities,
  libraryPorts,
  type SnapshotReader,
} from '../resources/library/index'
import {
  scanIconAudit,
  pageIconAudit,
  iconAuditCapability,
  type AuditReport,
} from '../resources/audit/index'
import { visibleIds, visibleVersion, type ResourceSetup } from './resourceScope'
import type { Workspace } from './workspace'

export type ResourcePorts = Pick<PlanHost, 'resolve' | 'actions' | 'inspect'>
export const resourceAction = (p: ChangePlan) =>
  p.diffs.length === 1 &&
  p.diffs[0].kind === 'action' &&
  /^(resources\.|entry\.|library\.)/.test(p.diffs[0].capabilityId)
    ? p.diffs[0].capabilityId
    : undefined

export function resourceServices(
  authority: Authority,
  read: SnapshotReader = () => null,
  stage: Parameters<typeof createEntryManager>[0]['stage'] = async () => refuse('denied')
) {
  const confirmation = createEntryConfirmation()
  const entries = createEntryManager({
    authority,
    stage,
    confirm: confirmation.confirm,
    changed: (placeNewIcons = false) =>
      void emitTo('main', LAUNCHPAD_LAYOUT_RESET_EVENT, { placeNewIcons }).catch(() => {}),
  })
  const categories = createCategoryService(authority)
  const library = libraryPorts(read)
  function ports(p: ChangePlan): ResourcePorts | undefined {
    const id = resourceAction(p)
    if (id?.startsWith('library.')) return library
    if (id?.startsWith('entry.')) return entries
    if (id === 'resources.categories.edit' || id === 'resources.visibility.edit') return categories
  }
  return { entries, categories, confirmation, ports }
}
export type Services = ReturnType<typeof resourceServices>
export type ResourcePanel = {
  services: Services
  items: { id: string; name: string }[]
  context: OperationContext
  report?: AuditReport
  run: (call: CapabilityCall, signal: AbortSignal) => Promise<Result<unknown>>
  signal: AbortSignal
  version: string
}
export function attachResources(
  ws: Workspace,
  setup: ResourceSetup,
  authority: Authority,
  signal: AbortSignal,
  current: () => boolean,
  items: ResourcePanel['items'],
  render: (panel: ResourcePanel) => void
) {
  let local: OperationContext | undefined,
    staging = false,
    waiting: ((r: Result<unknown>) => void) | undefined
  let version = setup.version
  let baseline = ws.context().baseline
  const active = () => current() && !signal.aborted
  const context = () => local ?? ws.context()
  const before = async () =>
    active() && (!version || version === (await visibleVersion())) && active()
  const services = resourceServices(authority, setup.read, (diff, request) => stage(diff, request))
  const removers: (() => void)[] = []
  async function create(
    ctx: OperationContext,
    patch: Parameters<typeof ws.plans.create>[1],
    abort?: AbortSignal
  ) {
    return guarded(async () => {
      ensure(!staging && !ws.plan() && equal(ctx, context()) && !abort?.aborted, 'conflict')
      staging = true
      try {
        ensure(await before(), 'conflict')
        const result = unwrap(await ws.plans.create(ctx, patch))
        if (result && (abort?.aborted || !active() || !equal(ctx, context()))) {
          await ws.plans.cancel(result)
          return refuse('cancelled')
        }
        if (result) await ws.load(result)
        return success(result)
      } finally {
        staging = false
      }
    })
  }
  async function stage(d: ActionDiff, r: ExecutionRequest) {
    const result = await create(r.context, { changes: [d] }, r.signal)
    if (!result.ok) return refuse(result.reason)
    if (!result.value) return refuse('conflict')
    return success({ planId: result.value.planId, revision: result.value.revision })
  }
  function request(abort: AbortSignal): ExecutionRequest {
    return { context: context(), signal: abort, callId: crypto.randomUUID(), confirmation: null }
  }
  const panel: ResourcePanel = {
    services,
    items,
    context: ws.context(),
    signal,
    version: version ?? '',
    async run(call, abort) {
      if (!active() || waiting || local || ws.plan() || abort.aborted) return refuse('denied')
      const ctx = structuredClone(ws.context())
      const entry = call.id.startsWith('entry.')
      if (entry) {
        if (call.id === 'entry.import.preview') {
          const handle = (call.args as { handle?: string }).handle
          if (!handle || !/^selection-[a-f0-9-]{36}$/.test(handle)) return refuse('invalid')
          ctx.scope.allowedIds = [...ctx.scope.allowedIds, handle]
        }
        ctx.baseline = baseline
        local = ctx
      }
      try {
        if (!(await before())) return refuse('conflict')
        const result = await ws.registry.execute(call, request(abort))
        if (!entry || !result.ok) return result
        if (!ws.plan() || abort.aborted || !active()) return refuse('cancelled')
        const outcome = await new Promise<Result<unknown>>(resolve => {
          const cancel = () => finish(refuse('cancelled'))
          const finish = (value: Result<unknown>) => {
            waiting = undefined
            abort.removeEventListener('abort', cancel)
            signal.removeEventListener('abort', cancel)
            resolve(value)
          }
          waiting = finish
          abort.addEventListener('abort', cancel, { once: true })
          signal.addEventListener('abort', cancel, { once: true })
        })
        if (outcome.ok && active()) {
          version = await visibleVersion()
          baseline = `${ctx.baseline.split(':')[0]}:${ws.requiresBackup()?'zip:':''}${crypto.randomUUID()}:${version}`
          await ws.load(null)
          panel.context = { ...ws.context(), baseline }
          panel.version = version
          render({ ...panel })
        }
        return outcome
      } finally {
        if (!ws.plan()) local = undefined
      }
    },
  }
  if (setup.read) {
    removers.push(registerLibraryCapabilities(ws.registry, setup.read, { create }))
  } else {
    removers.push(services.entries.register(ws.registry))
    removers.push(registerCategoryCapabilities(ws.registry, services.categories, stage))
    removers.push(
      ws.registry.register({
        id: iconAuditCapability.id,
        version: 1,
        aliases: ['扫描', '重复', '失效', 'duplicates', 'invalid'],
        description:
          '只读扫描本次勾选入口，疑似重复不是删除依据 / Audit selected visible icons only',
        objectTypes: ['visibleIcon'],
        dependencies: [],
        risk: 'L0',
        previewable: false,
        recoverable: false,
        parameters: obj({
          offset: opt(int({ minimum: 0 })),
          limit: opt(int({ minimum: 1, maximum: 100 })),
        }),
        resolve: (_, ctx) => success(visibleIds(ctx)),
        async execute({ offset, limit }, req) {
          if (!(await before())) return refuse('conflict')
          const report = await scanIconAudit({
            authorizedVisibleIds: visibleIds(req.context),
            signal: req.signal,
          })
          if (req.signal.aborted || !equal(context(), req.context) || !(await before()))
            return refuse('conflict')
          render({ ...panel, report })
          return success(pageIconAudit(report, offset, limit))
        },
      })
    )
    render(panel)
  }
  return {
    services,
    context,
    before,
    settle: (result: Result<unknown>) => waiting?.(result),
    busy: () => !!waiting || !!local,
    dispose() {
      const plan = ws.plan()
      if (plan?.state === 'preview' && resourceAction(plan) === 'resources.categories.edit') {
        void ws.plans
          .get(plan)
          .then(row => {
            if (row.ok && ['preview', 'cancelled', 'conflict'].includes(row.value.state))
              services.categories.clear(plan.diffs[0].id, plan.context)
          })
          .catch(() => {})
      }
      waiting?.(refuse('cancelled'))
      removers.forEach(remove => remove())
    },
  }
}
export type ResourceBinding = ReturnType<typeof attachResources>
