import { invoke } from '@tauri-apps/api/core'
import { compile } from '@earendil-works/pi-schema'
import { parsePersistedLayoutStrict } from '../../icon-grid/services/layoutStore'
import { preferenceTopics } from '../agentMemory'
import {
  checkScope,
  success,
  type OperationContext,
  type PersistedLayout,
  type PublicSettings,
  type SettingKey,
} from '../contracts/index'
import { ensure, guarded, unwrap } from '../plans/journal'
import { equal } from '../plans/layout'
import {
  resolvePreference,
  type PreferenceChoice,
  type PreferencePolicy,
  type PreferenceTopic,
} from '../preferences/index'
import { keys, pick, preferenceSchema, toPublic, type Preferences } from '../product/search/options'
import { layoutTargets, safeLabel, type LibrarySnapshot } from '../resources/library/model'
import { publicValue, type SettingsSnapshot } from '../settings/query'
import type { SearchSettings, SearchPreferenceKey } from '../../../lib/search/settings'

export const appearanceKeys = [
  'iconSize',
  'iconCornerRadius',
  'iconOpacity',
  'titleLineCount',
  'themeMode',
  'themeAccentColor',
  'folderMaterial',
  'selectedForegroundTone',
  'autoExtractThemeColor',
  'launchpadBackgroundImage',
  'launchpadBackgroundSource',
  'launchpadBackgroundOverlay',
  'launchpadBackgroundBlur',
  'launchpadLabelTone',
] as const
export const windowKeys = ['windowMode', 'windowPersistent', 'desktopTileEnabled'] as const
export const layoutKeys = ['dockEnabled', 'drawerModeEnabled'] as const
export const scenarioKeys = [
  ...appearanceKeys,
  ...windowKeys,
  ...layoutKeys,
] as const satisfies readonly SettingKey[]
export type ScenarioKey = (typeof scenarioKeys)[number]
export type Rules = Partial<Record<PreferenceTopic, Exclude<PreferenceChoice, 'protect'> | null>>
export type ScenarioSelection = {
  layout: boolean
  settings: readonly ScenarioKey[]
  search: readonly SearchPreferenceKey[]
  rules: Rules
}
export interface Scenario {
  id: string
  name: string
  mode: OperationContext['layoutMode']
  layout: PersistedLayout | null
  settings: Partial<Pick<PublicSettings, ScenarioKey>>
  search: Preferences
  rules: Rules
}
export interface ScenarioState {
  version: 1
  revision: number
  scenarios: Scenario[]
  rules: Rules
}
export interface ScenarioSnapshot {
  library: LibrarySnapshot
  settings: SettingsSnapshot
  search: SearchSettings
  migrationPending: boolean
  policy: PreferencePolicy
}
export interface ScenarioStore {
  read(): Promise<ScenarioState>
  write(next: ScenarioState, expected: number): Promise<void>
}
const key = ['desktopgo', 'ai', 'scenarios', 'v1'].join('.')
export const desktopScenarios: ScenarioStore = {
  async read() {
    const raw = await invoke<string | null>('get_layout_payload', { key })
    return raw === null ? { version: 1, revision: 0, scenarios: [], rules: {} } : JSON.parse(raw)
  },
  async write(next, expectedRevision) {
    await invoke('set_layout_payload', { key, payload: JSON.stringify(next), expectedRevision })
  },
}
const searchValidator = compile(preferenceSchema)
export function validateRules(rules: Rules) {
  ensure(rules && typeof rules === 'object' && !Array.isArray(rules))
  for (const [topic, choice] of Object.entries(rules)) {
    ensure(preferenceTopics.includes(topic as PreferenceTopic))
    ensure(
      choice === null ||
        (topic === 'grouping' ? ['sidebar', 'folders'] : ['prefer', 'avoid']).includes(choice)
    )
  }
}
// Scene rules are explicit local defaults, never edits to memory or authority.
export function scenarioPreference(
  policy: PreferencePolicy,
  rules: Rules,
  topic: PreferenceTopic,
  task?: Exclude<PreferenceChoice, 'protect'>
) {
  validateRules(rules)
  const choice = task ?? rules[topic] ?? undefined
  return resolvePreference(policy, topic, choice)
}
export function validateScenario(s: Scenario) {
  ensure(/^scene:[a-f0-9-]{36}$/.test(s.id) && safeLabel(s.name))
  ensure(s.mode === 'paged' || s.mode === 'scroll')
  ensure(
    equal(Object.keys(s).sort(), ['id', 'layout', 'mode', 'name', 'rules', 'search', 'settings'])
  )
  if (s.layout !== null) {
    const version =
      s.layout.placements || s.layout.checksum
        ? 10
        : s.layout.scrollGroupItemsExplicit === false
          ? 8
          : 9
    const parsed = parsePersistedLayoutStrict(JSON.stringify({ ...s.layout, version }), s.mode)
    ensure(s.mode === 'scroll' || !parsed.scrollGroups?.length)
    s.layout = parsed
  }
  validateRules(s.rules)
  ensure(
    keys(s.search).length === Object.keys(s.search).length &&
      searchValidator.check(toPublic(s.search))
  )
  for (const [k, v] of Object.entries(s.settings)) {
    ensure(scenarioKeys.includes(k as ScenarioKey), 'protected')
    ensure(v !== null && equal(publicValue(k as SettingKey, v), v))
  }
  ensure(
    s.layout ||
      Object.keys(s.settings).length ||
      keys(s.search).length ||
      Object.keys(s.rules).length
  )
  return s
}
export async function readScenarios(store: ScenarioStore = desktopScenarios) {
  const state = structuredClone(await store.read())
  ensure(
    state.version === 1 && Number.isSafeInteger(state.revision) && state.revision >= 0,
    'unsupported-version'
  )
  ensure(
    Array.isArray(state.scenarios) &&
      new Set(state.scenarios.map(s => s.id)).size === state.scenarios.length
  )
  state.scenarios.forEach(validateScenario)
  validateRules(state.rules)
  return state
}
export function scenarioTargets(s: Scenario) {
  return [
    ...new Set([
      s.id,
      ...Object.keys(s.settings),
      ...keys(s.search).map(k => `search.${k}`),
      ...Object.keys(s.rules).map(k => `scene.rule.${k}`),
      ...(s.layout
        ? [`library:${s.mode}`, 'launchpadGridViewMode', ...layoutTargets(s.layout)]
        : []),
    ]),
  ]
}
export function captureScenario(
  name: string,
  selection: ScenarioSelection,
  snapshot: ScenarioSnapshot
) {
  const { library, settings, search } = snapshot
  ensure(!selection.layout || library.current, 'missing')
  const values = Object.fromEntries(
    selection.settings.map(k => {
      ensure(scenarioKeys.includes(k), 'protected')
      const v = publicValue(k, settings.saved[k])
      ensure(v !== null && !settings.unavailable?.includes(k), 'missing')
      return [k, v]
    })
  )
  const selected = pick(search, [...selection.search])
  ensure(keys(selected).length === selection.search.length)
  return validateScenario(
    structuredClone({
      id: `scene:${crypto.randomUUID()}`,
      name: name.trim(),
      mode: library.mode,
      layout: selection.layout ? library.current : null,
      settings: values,
      search: selected,
      rules: selection.rules,
    })
  )
}
export function compareScenarios(a: Scenario, b: Scenario) {
  const rows = []
  for (const group of ['settings', 'search', 'rules'] as const) {
    const left: Record<string, unknown> = a[group],
      right: Record<string, unknown> = b[group]
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (!equal(left[key], right[key]))
        rows.push({ group, key, before: left[key], after: right[key] })
    }
  }
  return rows
}
export function saveScenario(
  store: ScenarioStore,
  context: OperationContext,
  expected: number,
  name: string,
  input: string | { selection: ScenarioSelection; snapshot: ScenarioSnapshot },
  current: (targets: string[], scene: Scenario) => boolean
) {
  return guarded(async () => {
    ensure(context.mode !== 'suggest' && context.source === 'scene', 'denied')
    const state = await readScenarios(store)
    ensure(state.revision === expected, 'conflict')
    const copy = typeof input === 'string'
    const source = copy ? state.scenarios.find(s => s.id === input) : null
    ensure(!context.locked || (source && context.selectedIds.includes(source.id)), 'protected')
    if (copy) ensure(source, 'missing')
    else
      ensure(
        input.snapshot.library.mode === context.layoutMode &&
          input.snapshot.library.baseline === context.baseline &&
          input.snapshot.settings.baseline === context.baseline,
        'conflict'
      )
    const scene = copy
      ? validateScenario({ ...source!, id: `scene:${crypto.randomUUID()}`, name: name.trim() })
      : captureScenario(name, input.selection, input.snapshot)
    ensure(
      !state.scenarios.some(s => s.name.toLowerCase() === scene.name.toLowerCase()),
      'conflict'
    )
    const targets = ['scenes', ...scenarioTargets(scene).slice(1), ...(source ? [source.id] : [])]
    unwrap(checkScope(context.scope, copy ? 'scene.copy' : 'scene.save', targets))
    ensure(current(targets, scene), 'denied')
    await store.write(
      { ...state, revision: expected + 1, scenarios: [...state.scenarios, scene] },
      expected
    )
    const actual = await readScenarios(store)
    ensure(
      actual.scenarios.some(s => equal(s, scene)),
      'partial'
    )
    return success(scene)
  })
}
