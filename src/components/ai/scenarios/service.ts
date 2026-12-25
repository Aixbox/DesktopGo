import {
  checkScope,
  refuse,
  success,
  type Authority,
  type AuthorizationCheck,
  type CapabilityInfo,
  type ChangePlan,
  type ConfirmationScope,
  type ExecutionRequest,
  type OperationContext,
  type PlanRef,
  type Result,
  type SettingDiff,
} from '../contracts/index'
import { createSettingsEffects, type EffectsPort } from '../effects/index'
import { createPlanEffectAuthority } from '../effects/authority'
import {
  createPlanCoordinator,
  type ActionDiff,
  type ActionEffect,
  type ActionExecutor,
  type JournalStorage,
  type LayoutPipeline,
  type PlanHost,
  type PlanRecord,
} from '../plans/index'
import { desktopJournal, ensure, findRecord, guarded, unwrap } from '../plans/journal'
import { checkUndoLayout, equal } from '../plans/layout'
import {
  checkPreferenceWrite,
  type PreferencePolicy,
  type PreferenceTopic,
} from '../preferences/index'
import { parseDiff } from '../product/search/options'
import { layoutTargets } from '../resources/library/model'
import { describeSetting } from '../settings/catalog'
import {
  previewScenario,
  ruleDiff,
  scenarioImpacts,
  scenarioPipeline,
  type ScenarioReader,
} from './preview'
import {
  desktopScenarios,
  readScenarios,
  saveScenario,
  scenarioKeys,
  validateRules,
  type Rules,
  type ScenarioSelection,
  type ScenarioStore,
} from './store'

export interface ScenarioHost {
  authority: Authority
  effects: EffectsPort
  consumeBackup?: PlanHost['consumeBackup']
  requiresBackup?:()=>boolean
  search: { resolve: PlanHost['resolve']; actions: ActionExecutor }
  read: ScenarioReader
  measure: LayoutPipeline['measure']
  /** Trusted baseline including policy, catalog, scene and settings. Undo checks touched resources only. */
  current(
    context: OperationContext,
    direction: 'submit' | 'undo' | 'save',
    row?: PlanRecord
  ): boolean
  policy(): Promise<PreferencePolicy>
  beforeSave?: Parameters<typeof saveScenario>[6]
  store?: ScenarioStore
  storage?: JournalStorage
}
const capability = (id: string, description: string): CapabilityInfo => ({
  id,
  description,
  version: 1,
  risk: 'L2',
  recoverable: true,
  previewable: true,
  aliases: [description],
  objectTypes: ['scene'],
  dependencies: ['scene.preview'],
})
export const sceneLayout = capability('scene.layout', '场景布局 / Scene layout')
export const sceneRules = capability('scene.rules', '场景偏好规则 / Scene preferences')
function parseRules(diff: ActionDiff) {
  const before: Rules = JSON.parse(diff.before),
    after: Rules = JSON.parse(diff.after)
  validateRules(before)
  validateRules(after)
  const revision = Number(diff.id.split(':')[1])
  ensure(/^scene\.rules:\d+:[a-f0-9-]{36}$/.test(diff.id) && Number.isSafeInteger(revision))
  const expected = ruleDiff(before, after, revision)
  ensure(expected && equal({ ...expected, id: diff.id }, diff))
  return { before, after, revision }
}
function matches(current: Rules, expected: Rules) {
  return (Object.keys(expected) as PreferenceTopic[]).every(
    t => (current[t] ?? null) === expected[t]
  )
}
function ruleAction(
  host: ScenarioHost,
  store: ScenarioStore,
  d: ActionDiff,
  request: ExecutionRequest,
  undo: boolean,
  beforeWrite?: () => Promise<void>
) {
  return guarded<ActionEffect>(async () => {
    const { before, after, revision } = parseRules(d)
    const state = await readScenarios(store)
    ensure(
      (undo || state.revision === revision) && matches(state.rules, undo ? after : before),
      'conflict'
    )
    const next = undo ? before : after
    const rules = { ...state.rules, ...next }
    for (const topic of Object.keys(next) as PreferenceTopic[])
      if (next[topic] === null) delete rules[topic]
    const check = request as AuthorizationCheck
    ensure(
      check.confirmation && equal((check.args as { diff: ActionDiff }).diff, d),
      'confirmation-required'
    )
    await beforeWrite?.()
    const grant = unwrap(host.authority.current(check))
    ensure(
      !request.signal.aborted &&
        grant.version === request.context.authorizationVersion &&
        grant.callerId === request.context.callerId &&
        grant.expiresAt > host.authority.now(),
      'denied'
    )
    unwrap(checkScope(grant.scope, sceneRules.id, d.targetIds))
    const updated = { ...state, rules, revision: state.revision + 1 }
    try {
      await store.write(updated, state.revision)
      const actual = await readScenarios(store)
      ensure(actual.revision === updated.revision && matches(actual.rules, next))
    } catch {
      return success({ diffId: d.id, state: 'manual', reason: 'partial' })
    }
    return success({
      diffId: d.id,
      state: undo ? 'restored' : 'applied',
      ...(!undo && { compensationRef: d.id }),
    })
  })
}
export function createScenarioService(host: ScenarioHost) {
  const store = host.store ?? desktopScenarios,
    storage = host.storage ?? desktopJournal
  const pipeline = scenarioPipeline(host.read, store, host.measure)
  const drafts = createPlanCoordinator(
    { authority: host.authority, resolve: async () => refuse('denied') },
    { storage, pipeline,requiresBackup:host.requiresBackup }
  )
  function granted(
    context: OperationContext,
    targetIds: string[],
    id: 'scene.preview' | 'scene.copy' | 'scene.save',
    args: unknown
  ) {
    const preview = id === 'scene.preview'
    const result = host.authority.current({
      context,
      callId: crypto.randomUUID(),
      confirmation: null,
      signal: new AbortController().signal,
      targetIds,
      capability: {
        ...capability(id, preview ? '场景预览 / Scenario preview' : '保存场景 / Save scenario'),
        risk: preview ? 'L1' : 'L2',
        dependencies: [],
        recoverable: preview,
      },
      args,
    })
    return (
      result.ok &&
      result.value.callerId === context.callerId &&
      result.value.version === context.authorizationVersion &&
      result.value.expiresAt > host.authority.now() &&
      checkScope(result.value.scope, id, targetIds).ok &&
      host.current(context, preview ? 'submit' : 'save')
    )
  }
  function preview(context: OperationContext, id: string) {
    if (!host.current(context, 'submit')) return Promise.resolve(refuse('conflict'))
    return previewScenario(context, id, host.read, store, drafts, targets =>
      granted(context, targets, 'scene.preview', { id })
    )
  }
  function save(
    context: OperationContext,
    revision: number,
    name: string,
    selection: ScenarioSelection | string
  ) {
    const snapshot = typeof selection === 'string' ? null : host.read(context, context.layoutMode)
    if (!snapshot && typeof selection !== 'string') return Promise.resolve(refuse('conflict'))
    return saveScenario(
      store,
      context,
      revision,
      name,
      typeof selection === 'string' ? selection : { selection, snapshot: snapshot! },
      (targetIds, scene) => {
        const id = typeof selection === 'string' ? 'scene.copy' : 'scene.save'
        return granted(context, targetIds, id, { id: scene.id, revision })
      },host.beforeSave
    )
  }
  // A new bridge per call prevents an earlier approval from becoming authority for another operation.
  function confirm(
    ref: PlanRef,
    request: ExecutionRequest,
    scopes: readonly ConfirmationScope[],
    direction: 'submit' | 'undo' = 'submit'
  ): Promise<Result<ChangePlan>> {
    return guarded(async () => {
      const row = findRecord(await storage.read(), ref)
      const { plan } = row
      const selected = plan.diffs.filter(d => plan.selectedDiffIds.includes(d.id))
      ensure(plan.revision === 1 && selected.length === plan.diffs.length, 'conflict')
      const policyRevision = (await host.policy()).revision
      const layout = selected.find(d => d.kind === 'action' && d.capabilityId === sceneLayout.id)
      const impacts = selected.flatMap(d => {
        const affected = scenarioImpacts(d, row.preview)
        // A layout that adapted to a no-op must already have been dropped by the pipeline.
        ensure(affected.length, 'conflict')
        return affected
      })
      if (layout && direction === 'undo' && plan.state === 'applied') {
        // Compare the three-way inverse against live data, not an old whole-layout backup.
        const receipt = row.receipts.find(r => r.ids.includes(layout.id))?.layout
        ensure(receipt && row.preview, 'missing')
        const { live, restored } = await checkUndoLayout(row.preview, receipt)
        impacts.push(
          ...scenarioImpacts(layout, { mode: row.preview.mode, original: restored, draft: live })
        )
      }
      const guard = () => checkPreferenceWrite(policyRevision, impacts, () => host.policy())
      const bridge = createPlanEffectAuthority(host.authority)
      const beforeWrite = async () => {
        unwrap(await guard())
        ensure(!request.signal.aborted && host.current(request.context, direction, row), 'conflict')
      }
      const effects = createSettingsEffects(
        {
          ...host.effects,
          async write(changes, check, restoring) {
            await beforeWrite()
            check()
            return host.effects.write(changes, check, restoring)
          },
        },
        bridge.effects,
        selected.filter((d): d is SettingDiff => d.kind === 'setting'),
        row.receipts
      )
      const resolve: PlanHost['resolve'] = (live, d, op, r) =>
        guarded(async () => {
          ensure(
            op === direction &&
              equal(live.plan, plan) &&
              equal(live.preview, row.preview) &&
              equal(live.receipts, row.receipts) &&
              host.current(r.context, direction, live),
            'conflict'
          )
          unwrap(await guard())
          if (d.kind === 'setting') {
            ensure(
              d.key === 'launchpadGridViewMode' || scenarioKeys.some(k => k === d.key),
              'protected'
            )
            const meta = describeSetting(d.key)
            unwrap(await effects.check(d, direction))
            return success({
              capability: { ...capability('settings.apply', meta.name), risk: meta.risk },
              targetIds: [d.key],
              crossMode: d.key === 'launchpadGridViewMode',
            })
          }
          if (d.capabilityId === 'search.save') {
            ensure(parseDiff(d))
            return host.search.resolve(live, d, op, r)
          }
          if (d.capabilityId === sceneLayout.id) {
            if (direction === 'submit')
              ensure(d.id.split(':')[1] === String(policyRevision), 'conflict')
            const layout = live.preview
            ensure(layout && live.layoutIds.includes(d.id) && layout.mode === d.before, 'conflict')
            ensure(
              [...layoutTargets(layout.original), ...layoutTargets(layout.draft)].every(id =>
                d.targetIds.includes(id)
              ),
              'protected'
            )
            return success({
              capability: sceneLayout,
              targetIds: d.targetIds,
              crossMode: layout.mode !== plan.context.layoutMode,
            })
          }
          const { before, after, revision } = parseRules(d)
          const state = await readScenarios(store)
          ensure(
            direction === 'undo'
              ? matches(state.rules, after)
              : revision === state.revision && matches(state.rules, before),
            'conflict'
          )
          return success({ capability: sceneRules, targetIds: d.targetIds })
        })
      const actions: ActionExecutor = {
        async apply(d, r, gate) {
          const valid = await guard()
          if (!valid.ok) return refuse(valid.reason)
          return d.capabilityId === sceneRules.id
            ? ruleAction(host, store, d, r, false, gate)
            : host.search.actions.apply(d, r, gate)
        },
        async compensate(receipt, r, gate) {
          const valid = await guard()
          if (!valid.ok) return refuse(valid.reason)
          const d = ((r as AuthorizationCheck).args as { diff: ActionDiff }).diff
          if (d.capabilityId === sceneRules.id)
            return receipt === d.id ? ruleAction(host, store, d, r, true, gate) : refuse('invalid')
          return host.search.actions.compensate(receipt, r, gate)
        },
      }
      // W02 owns layout writes (including inverse writes). Recheck after authority.consume
      // at its durable execution fence and each checkpoint preceding the final layout batch.
      const checkedStorage: JournalStorage = {
        read: () => storage.read(),
        async write(next, expected) {
          const pending = findRecord(next, ref)
          if (
            layout &&
            pending.plan.state === 'applying' &&
            (direction === 'undo' || !pending.receipts.some(r => r.layout))
          )
            unwrap(await guard())
          return storage.write(next, expected)
        },
      }
      const plans = createPlanCoordinator(
        {
          authority: bridge.authority,
          consumeBackup: host.consumeBackup,
          beforeWrite,
          resolve,
          actions,
          settings: {
            async apply(diffs, r) {
              const valid = await guard()
              return valid.ok ? effects.executor.apply(diffs, r) : refuse(valid.reason)
            },
            async compensate(receipt, r) {
              const valid = await guard()
              return valid.ok ? effects.executor.compensate(receipt, r) : refuse(valid.reason)
            },
          },
        },
        { storage: checkedStorage }
      )
      return plans.confirm(ref, request, scopes, direction)
    })
  }
  return {
    read: () => readScenarios(store),
    preview,
    save,
    confirm,
    cancel: drafts.cancel,
    layout: drafts.preview,
    get: drafts.get,
    history: drafts.history,
  }
}
export type ScenarioService = ReturnType<typeof createScenarioService>
