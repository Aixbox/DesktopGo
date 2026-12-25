import { adaptVersion, compareLayouts, iconIds } from '../../layout-library/versions'
import {
  checkScope,
  success,
  type ChangePlan,
  type LayoutDraft,
  type OperationContext,
  type PlanDiff,
} from '../contracts/index'
import { initializeGroupLayout } from '../groups/baseline'
import type { ActionDiff, LayoutPipeline, PlanCoordinator } from '../plans/index'
import { ensure, guarded, unwrap } from '../plans/journal'
import { equal } from '../plans/layout'
import { protectScope, type PreferenceImpact, type PreferenceTopic } from '../preferences/index'
import { keys, parseDiff, pick, preferenceDiff } from '../product/search/options'
import { layoutTargets } from '../resources/library/model'
import { planSettings, type SettingChange } from '../settings/plan'
import { layoutImpacts, normalizedWidget } from './layoutImpacts'
import {
  appearanceKeys,
  readScenarios,
  scenarioTargets,
  type Rules,
  type Scenario,
  type ScenarioSnapshot,
  type ScenarioStore,
} from './store'

export type ScenarioReader = (
  context: OperationContext,
  mode: Scenario['mode']
) => ScenarioSnapshot | null
export type Notice = {
  code:
    | 'missing'
    | 'retained'
    | 'reflow'
    | 'crossMode'
    | 'restart'
    | 'filter'
    | 'inherited'
    | 'widget'
    | 'linked'
    | 'unavailable'
    | 'conflict'
    | 'protected'
    | 'invalid'
  key: string
}
export interface ScenarioPreview {
  plan: ChangePlan | null
  notices: Notice[]
  blocked: boolean
}
export function scenarioImpacts(
  d: PlanDiff,
  layout?: Pick<LayoutDraft, 'mode' | 'original' | 'draft'>
): PreferenceImpact[] {
  if (d.kind === 'setting') {
    const topics: PreferenceTopic[] = ['settings']
    if (appearanceKeys.some(k => k === d.key)) topics.push('theme')
    if (d.key.startsWith('icon') || d.key === 'titleLineCount') topics.push('icons')
    if (d.key === 'dockEnabled') topics.push('dock')
    if (['launchpadGridViewMode', 'dockEnabled', 'drawerModeEnabled'].includes(d.key))
      topics.push('layout')
    return [{ id: d.key, topics }]
  }
  if (d.capabilityId === 'scene.layout') {
    ensure(layout, 'missing')
    return layoutImpacts(d, layout)
  }
  ensure(d.capabilityId === 'search.save' || d.capabilityId === 'scene.rules', 'invalid')
  return d.targetIds.map(id => ({
    id,
    topics:
      d.capabilityId === 'search.save'
        ? ['search']
        : [id.slice('scene.rule.'.length) as PreferenceTopic],
  }))
}
const ruleIds = (rules: Rules) => Object.keys(rules).map(t => `scene.rule.${t}`)
export function ruleDiff(current: Rules, selected: Rules, revision: number): ActionDiff | null {
  const fields = (Object.keys(selected) as PreferenceTopic[]).filter(
    t => (current[t] ?? null) !== selected[t]
  )
  if (!fields.length) return null
  const subset = (r: Rules) =>
    JSON.stringify(Object.fromEntries(fields.map(t => [t, r[t] ?? null])))
  return {
    id: `scene.rules:${revision}:${crypto.randomUUID()}`,
    kind: 'action',
    capabilityId: 'scene.rules',
    capabilityVersion: 1,
    targetIds: ruleIds(JSON.parse(subset(selected))),
    before: subset(current),
    after: subset(selected),
    risk: 'L2',
    dependsOn: [],
    preview: 'description',
    recovery: 'undo',
  }
}
export function scenarioPipeline(
  read: ScenarioReader,
  store: ScenarioStore,
  measure: LayoutPipeline['measure']
): LayoutPipeline {
  return {
    measure,
    async build({ selected, context, measurement, settings, ref, previous }) {
      const [action] = selected
      ensure(selected.length === 1 && action.capabilityId === 'scene.layout')
      const state = await readScenarios(store)
      const scene = state.scenarios.find(s => s.id === action.targetIds[0])
      ensure(scene?.layout, 'missing')
      const mode = scene.mode
      const snapshot = read(context, mode)
      ensure(
        snapshot &&
          snapshot.library.mode === mode &&
          snapshot.library.baseline === context.baseline,
        'conflict'
      )
      const { current, icons } = snapshot.library
      const { draft, missing, retained } = adaptVersion(
        scene.layout,
        icons.map(i => i.id)
      )
      const result = unwrap(
        initializeGroupLayout(
          { ...ref, mode, measurement, settings, layoutRevision: draft.revision ?? 0 },
          { paged: null, scroll: null, [mode]: draft },
          icons,
          i => `Group ${i + 1}`,
          snapshot.settings.saved.dockEnabled
        )
      )
      if (previous?.edits.length)
        ensure(
          equal(previous.original, current) && equal(previous.measurement, measurement),
          'conflict'
        )
      const target = previous?.edits.length ? previous.draft : result.preview.draft
      ensure(
        layoutTargets(target).every(id => action.targetIds.includes(id)),
        'protected'
      )
      ensure(action.id.split(':')[1] === String(snapshot.policy.revision), 'conflict')
      const impacts = scenarioImpacts(action, { mode, original: current, draft: target })
      const checked = protectScope(snapshot.policy, context.scope, impacts)
      ensure(
        impacts.every(i => !checked.protectedIds.includes(i.id)),
        'protected'
      )
      const after = JSON.stringify({
        ...compareLayouts(current, target),
        mode,
        missing: missing.length,
        retained: retained.length,
        reflow: compareLayouts(scene.layout, target).reflow,
        columns: target.columns,
        capacity: target.pageSize,
      })
      return {
        mode,
        original: current,
        draft: target,
        actions: impacts.length ? [{ ...action, after }] : [],
      }
    },
  }
}
export function previewScenario(
  context: OperationContext,
  id: string,
  read: ScenarioReader,
  store: ScenarioStore,
  plans: PlanCoordinator,
  current: (targets: string[]) => boolean
) {
  return guarded<ScenarioPreview>(async () => {
    ensure(
      context.mode !== 'suggest' && (!context.locked || context.selectedIds.includes(id)),
      'denied'
    )
    const state = await readScenarios(store)
    const scene = state.scenarios.find(s => s.id === id)
    ensure(scene, 'missing')
    const mode = scene.layout ? scene.mode : context.layoutMode
    const snapshot = read(context, mode)
    ensure(
      snapshot &&
        snapshot.settings.baseline === context.baseline &&
        snapshot.library.baseline === context.baseline &&
        snapshot.library.mode === mode,
      'conflict'
    )
    const { library, settings, search, policy } = snapshot
    const notices: Notice[] = []
    let blocked = false
    const block = (code: Notice['code'], key: string) => {
      blocked = true
      notices.push({ code, key })
    }
    const changes: PlanDiff[] = []
    const desired = { ...scene.settings, ...(scene.layout ? { launchpadGridViewMode: mode } : {}) }
    const commands: SettingChange[] = Object.entries(desired)
      .filter(([key]) => {
        if (key === 'themeAccentColor' && desired.autoExtractThemeColor) {
          notices.push({ code: 'inherited', key })
          return false
        }
        return true
      })
      .map(([key, value]) => ({ op: 'set', key: key as keyof typeof desired, value }))
    const settingsPlan = commands.length ? planSettings(settings, commands) : null
    if (settingsPlan && !settingsPlan.ok) {
      block(
        settingsPlan.code === 'missing' ? 'unavailable' : 'conflict',
        settingsPlan.key ?? 'settings'
      )
      for (const command of commands) {
        if (
          command.op === 'set' &&
          (settings.saved[command.key] === undefined ||
            settings.unavailable?.includes(command.key)) &&
          command.key !== settingsPlan.key
        )
          block('unavailable', command.key)
      }
    }
    const planned = settingsPlan?.ok ? settingsPlan.value : null
    for (const d of planned?.draft.diffs ?? []) {
      if (!Object.prototype.hasOwnProperty.call(desired, d.key)) block('linked', d.key)
      if (planned?.restartRequired.includes(d.key)) notices.push({ code: 'restart', key: d.key })
      changes.push(d)
    }
    const fields = keys(scene.search).filter(k => search[k] !== scene.search[k])
    if (fields.length) {
      for (const key of fields)
        if (snapshot.migrationPending && ['maxResultsPerPage', 'sortBy'].includes(key))
          block('unavailable', key)
      if (
        fields.includes('defaultFilter') &&
        (scene.search.rememberLastFilter ?? search.rememberLastFilter)
      )
        notices.push({ code: 'filter', key: 'defaultFilter' })
      const diff = preferenceDiff(
        pick(search, fields),
        pick({ ...search, ...scene.search }, fields)
      )
      ensure(parseDiff(diff))
      changes.push(diff)
    }
    const rules = ruleDiff(state.rules, scene.rules, state.revision)
    if (rules) changes.push(rules)
    const layoutIds: string[] = []
    if (scene.layout) {
      const { current, icons } = library
      const catalog = icons.map(i => i.id)
      const { missing, retained } = adaptVersion(scene.layout, catalog)
      for (const key of missing) notices.push({ code: 'missing', key })
      for (const key of retained) notices.push({ code: 'retained', key })
      for (const key of iconIds(current)) if (!catalog.includes(key)) block('unavailable', key)
      const widgets = (s: typeof current) =>
        new Map(s?.items.filter(i => i.type === 'widget').map(i => [i.id, normalizedWidget(i)]))
      const liveWidgets = widgets(current),
        savedWidgets = widgets(scene.layout)
      for (const id of new Set([...liveWidgets.keys(), ...savedWidgets.keys()])) {
        if (!equal(liveWidgets.get(id), savedWidgets.get(id))) block('widget', id)
      }
      if (mode !== context.layoutMode) {
        notices.push({ code: 'crossMode', key: mode })
        if (!context.scope.operations.includes('layout.crossMode')) block('protected', mode)
      }
      const targetIds = [
        ...new Set([
          id,
          `library:${mode}`,
          ...layoutTargets(current),
          ...layoutTargets(scene.layout),
          ...catalog,
        ]),
      ]
      const layoutId = `scene.layout:${policy.revision}:${crypto.randomUUID()}`
      layoutIds.push(layoutId)
      changes.push({
        kind: 'action',
        id: layoutId,
        targetIds,
        capabilityId: 'scene.layout',
        capabilityVersion: 1,
        before: mode,
        after: '{}',
        risk: 'L2',
        dependsOn: planned?.draft.diffs.map(d => d.id) ?? [],
        preview: 'live',
        recovery: 'undo',
      })
    }
    const targets = [
      ...new Set([
        ...scenarioTargets(scene),
        ...changes.flatMap(d => (d.kind === 'setting' ? [d.key] : d.targetIds)),
      ]),
    ]
    unwrap(checkScope(context.scope, 'scene.preview', targets))
    ensure(current(targets), 'denied')
    // W02 builds the measured layout only after W04 has computed the selected settings.
    // Its pipeline checks the actual pair before any preview enters the journal.
    const impacts = changes.flatMap(d => (layoutIds.includes(d.id) ? [] : scenarioImpacts(d)))
    const scope = protectScope(policy, context.scope, impacts)
    for (const { id: key } of impacts) if (scope.protectedIds.includes(key)) block('protected', key)
    if (blocked) return success({ plan: null, notices, blocked })
    const prepared = await plans.create(context, {
      changes,
      layoutIds,
      settingsVersion: { baseline: settings.baseline, revision: settings.revision },
      atomicGroups: planned?.atomicGroups,
      separateConfirmations: planned?.separateConfirmations,
    })
    if (!prepared.ok && prepared.reason === 'protected' && layoutIds.length) {
      block('protected', `library:${mode}`)
      return success({ plan: null, notices, blocked })
    }
    const plan = unwrap(prepared)
    if (!current(targets)) {
      if (plan) await plans.cancel(plan)
      ensure(false, 'conflict')
    }
    for (const d of plan?.diffs ?? [])
      if (d.kind === 'action' && d.capabilityId === 'scene.layout' && JSON.parse(d.after).reflow)
        notices.push({ code: 'reflow', key: mode })
    return success({ plan, notices, blocked })
  })
}
