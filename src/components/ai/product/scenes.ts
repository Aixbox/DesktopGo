import { emitTo } from '@tauri-apps/api/event'
import { LAUNCHPAD_LAYOUT_RESET_EVENT } from '../../icon-grid/services/layoutStore'
import { preferenceTopics } from '../agentMemory'
import {
  createCapabilityRegistry,
  refuse,
  success,
  type Authority,
  type ChangePlan,
  type ExecutionRequest,
} from '../contracts/index'
import { requestInventory, projectedInventory } from '../conversation/inventory'
import { readPreferencePolicy } from '../preferences/index'
import { ensure, unwrap } from '../plans/journal'
import { equal } from '../plans/layout'
import { layoutTargets, loadLibrarySnapshot } from '../resources/library/model'
import {
  createScenarioService,
  registerScenarioCapabilities,
  scenarioKeys,
  readScenarios,
  scenarioTargets,
} from '../scenarios/index'
import { preferenceKeys } from './search/options'
import { registerSearchCapabilities } from './search/register'
import { searchService } from './search/service'
import { requestBackup } from './backup/gate'
import type { ProductInput } from './task'

export async function createScenes(
  input: ProductInput,
  grant: (ids: string[], ops: string[]) => void,
  proposal: (p: { name: string; copy?: string }) => void,
  present: (view: import('../scenarios/preview').ScenarioPreview) => void
) {
  const { ws, host, settings, valid, policy, verify, english } = input
  const context = ws.context()
  context.source = 'scene'
  context.scope = { operations: ['assistant.ask'], allowedIds: [], protectedIds: [] }
  const hidden = settings.effective?.showHiddenIconsEntry
  ensure(typeof hidden === 'boolean', 'unavailable')
  const project = () => requestInventory({ hidden, ids: [], excluded: [] })
  const projection = await project()
  const { icons } = projectedInventory(projection, null, context.layoutMode)
  const [state, paged, scroll, profile] = await Promise.all([
    readScenarios(),
    loadLibrarySnapshot({ ...context, layoutMode: 'paged' }, icons),
    loadLibrarySnapshot({ ...context, layoutMode: 'scroll' }, icons),
    searchService.preferences(),
  ])
  const libraries = { paged, scroll }
  const ids = [
    'scenes',
    'library:scroll',
    'library:paged',
    'launchpadGridViewMode',
    ...scenarioKeys,
    ...state.scenarios.flatMap(scenarioTargets),
    ...icons.map(i => i.id),
    ...layoutTargets(paged.current),
    ...layoutTargets(scroll.current),
    ...preferenceKeys.map(k => `search.${k}`),
    ...preferenceTopics.map(k => `scene.rule.${k}`),
  ]
  grant(ids, [
    'scene.list',
    'scene.compare',
    'scene.save',
    'scene.copy',
    'scene.preview',
    'scene.layout',
    'scene.rules',
    'layout.crossMode',
    'search.save',
    'settings.apply',
  ])
  const baseline = structuredClone(context)
  const live = () => valid() && equal(ws.context(), baseline)
  let ticket:
    | { plan: ChangePlan; direction: string; callId: string; used: Set<string>; until: number }
    | undefined
  const authority: Authority = {
    ...input.authority,
    consume(check) {
      const args = check.args as {
        direction: string
        diff: ChangePlan['diffs'][number]
        planId: string
        revision: number
      }
      if (
        !ticket ||
        !live() ||
        !authority.current(check).ok ||
        ticket.callId !== check.callId ||
        ticket.direction !== args.direction ||
        Date.now() >= ticket.until
      )
        return refuse('denied')
      const { plan, used } = ticket
      if (
        args.planId !== plan.planId ||
        args.revision !== plan.revision ||
        used.has(args.diff.id) ||
        !plan.diffs.some(d => equal(d, args.diff)) ||
        !plan.confirmations.some(c => c.diffIds[0] === args.diff.id && equal(c, check.confirmation))
      )
        return refuse('conflict')
      used.add(args.diff.id)
      return success(null)
    },
  }
  const search = registerSearchCapabilities(createCapabilityRegistry(authority), {
    authority,
    visible: () => false,
    show: () => {},
  })
  let backupCall: string | undefined
  const service = createScenarioService({
    authority,
    consumeBackup(plan, request) {
      if (
        !live() ||
        request.signal.aborted ||
        backupCall !== request.callId ||
        !ticket ||
        !equal(ticket.plan, plan)
      )
        return false
      backupCall = undefined
      return true
    },
    effects: host.port,
    search,
    measure: ws.measure,
    current: (ctx, _, row) =>
      live() &&
      equal(ctx, baseline) &&
      (!row || (!!ticket && Date.now() < ticket.until && equal(ticket.plan, row.plan))),
    policy: async () => {
      const [latest, currentScenes] = await Promise.all([readPreferencePolicy(), readScenarios()])
      ensure(
        live() &&
          equal(latest, policy) &&
          equal(state.scenarios, currentScenes.scenarios) &&
          (await project()).identity === projection.identity &&
          live(),
        'conflict'
      )
      return latest
    },
    read: (ctx, mode) =>
      live() && equal(ctx, baseline)
        ? {
            settings,
            policy,
            library: libraries[mode],
            search: profile.settings,
            migrationPending: profile.migrationPending,
          }
        : null,
  })
  const remove = registerScenarioCapabilities(
    ws.registry,
    service,
    state,
    (intent, r) => {
      if (!live() || r.signal.aborted) return false
      proposal(intent)
      return true
    },
    (view, r) => {
      if (!live() || r.signal.aborted) return false
      present(view)
      return true
    }
  )
  async function approve(plan: ChangePlan, direction: 'submit' | 'undo', stop: AbortSignal) {
    const signal = AbortSignal.any([input.signal, stop])
    const current = () => live() && !signal.aborted && context.mode === 'collaborate'
    await input.clearPreview()
    if (
      !current() ||
      plan.context.source !== 'scene' ||
      plan.context.callerId !== context.callerId ||
      plan.diffs.length !== plan.selectedDiffIds.length
    )
      return null
    for (const d of plan.diffs) {
      const label = d.kind === 'setting' ? d.key : d.capabilityId
      const detail =
        d.kind === 'setting'
          ? `${JSON.stringify(d.saved)} → ${JSON.stringify(d.target)}`
          : `${d.before} → ${d.after}`
      const prompt = english ? 'Approve this scene change?' : '批准此场景变更？'
      if (
        !current() ||
        d.risk === 'L4' ||
        (await window.confirm(
          `${prompt} · ${direction} · ${d.risk}\n${label} · v${plan.revision}\n${detail}`
        )) !== true
      )
        return null
    }
    if (!current() || !equal(unwrap(await service.get(plan)), plan)) return null
    if (
      direction === 'submit' &&
      (!(await verify()) || (await readScenarios()).revision !== state.revision)
    )
      return null
    if (!current()) return null
    const callId = crypto.randomUUID()
    if (direction === 'submit' && plan.context.baseline.split(':')[1] === 'zip') {
      if (
        !(await requestBackup(plan, signal)) ||
        !current() ||
        !(await verify()) ||
        (await readScenarios()).revision !== state.revision
      )
        return null
      backupCall = callId
    }
    ticket = { plan, direction, callId, used: new Set(), until: Date.now() + 60000 }
    const request: ExecutionRequest = { callId, context, signal, confirmation: null }
    return { request, scopes: plan.confirmations }
  }
  return {
    context,
    service,
    approve,
    showLayout: input.showScene,
    changed: () => emitTo('main', LAUNCHPAD_LAYOUT_RESET_EVENT, { placeNewIcons: false }),
    dispose() {
      ticket = undefined
      remove()
      search.dispose()
    },
  }
}
