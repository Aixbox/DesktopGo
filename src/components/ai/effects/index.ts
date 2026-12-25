import {
  checkScope,
  refuse,
  success,
  type ConfirmationScope,
  type ExecutionRequest,
  type PublicSettings,
  type Refusal,
  type Result,
  type SettingDiff,
  type SettingEffect,
  type SettingKey,
  type SettingsExecutor,
} from '../contracts/index'
import {
  describeSetting,
  publicValue,
  settingKeys,
  shortcutIdentity,
  type SettingsSnapshot,
} from '../settings/index'

export const shortcuts = ['launchpadShortcut', 'searchShortcut'] as const
export const isShortcut = (key: SettingKey): key is (typeof shortcuts)[number] =>
  shortcuts.some(k => key === k)
export type Value = PublicSettings[SettingKey]
export interface Observation {
  saved: Value
  effective: Value | null
  restart?: boolean
  readOnly?: boolean
}
export type Observations = Partial<Record<SettingKey, Observation>>
export interface Change {
  key: SettingKey
  before: Observation
  after: Observation
}
export interface EffectsPort {
  read(keys: readonly SettingKey[]): Promise<Observations>
  /** Grant/resource check before any item of a plan is written. */
  available?(changes: readonly Change[], restoring: boolean): boolean
  /** One setting, or the entire shortcut/wallpaper pair. Check again at the mutation. */
  write(changes: readonly Change[], guard: () => void, restoring: boolean): Promise<void>
}
export interface EffectAuthority {
  /** W02 host: verify the immutable selected diff, live grant, caller, plan version and
   * consumed per-item approval (including the second item of a linked batch). */
  current(
    diff: SettingDiff,
    request: ExecutionRequest,
    restoring: boolean
  ): Result<ConfirmationScope | null>
}
export const wallpaper = ['launchpadBackgroundImage', 'launchpadBackgroundSource'] as const
const linked = (key: SettingKey) =>
  isShortcut(key) ? shortcuts : wallpaper.some(k => k === key) ? wallpaper : [key]
const same = (key: SettingKey, a: unknown, b: unknown) =>
  isShortcut(key) && a != null && b != null
    ? !!shortcutIdentity(key, a) && shortcutIdentity(key, a) === shortcutIdentity(key, b)
    : JSON.stringify(a) === JSON.stringify(b)
const matches = (key: SettingKey, live: Observation | undefined, expected: Observation) =>
  !!live && same(key, live.saved, expected.saved) && same(key, live.effective, expected.effective)
const original = (d: SettingDiff): Observation => ({ saved: d.saved, effective: d.effective })
const goal = (d: SettingDiff, restart?: boolean): Observation => ({
  saved: d.target,
  effective: restart ? d.effective : d.target,
  restart,
})
/** The adapter proved it made no write. Never compensate another writer's value. */
export class StaleEffect extends Error {}
class Rejected extends Error {
  readonly code: Refusal
  constructor(code: Refusal) {
    super(code)
    this.code = code
  }
}
function requireState(valid: unknown, code: Refusal = 'conflict'): asserts valid {
  if (!valid) throw new Rejected(code)
}
const reason = (error: unknown): Refusal => (error instanceof Rejected ? error.code : 'failed')
function validate(d: SettingDiff) {
  requireState(
    d.kind === 'setting' && settingKeys.includes(d.key) && d.id === `setting:${d.key}`,
    'invalid'
  )
  const info = describeSetting(d.key)
  requireState(
    info.preview !== 'none' &&
      info.risk === d.risk &&
      info.preview === d.preview &&
      d.recovery === (d.risk === 'L3' ? 'compensate' : 'undo'),
    'protected'
  )
  for (const v of [d.saved, d.target, ...(d.effective === null ? [] : [d.effective])])
    requireState(v !== null && same(d.key, publicValue(d.key, v), v), 'invalid')
}
export async function observeSettings(
  port: EffectsPort,
  keys: readonly SettingKey[],
  version: Pick<SettingsSnapshot, 'baseline' | 'revision'>
): Promise<SettingsSnapshot> {
  const allowed = [
    ...new Set(keys.filter(k => settingKeys.includes(k) && describeSetting(k).preview !== 'none')),
  ]
  const values = await port.read(allowed)
  const saved: Partial<PublicSettings> = {},
    effective: Partial<PublicSettings> = {},
    unavailable: SettingKey[] = [],
    restartRequired: SettingKey[] = []
  for (const k of allowed) {
    const state = values[k],
      s = publicValue(k, state?.saved),
      e = publicValue(k, state?.effective)
    if (s !== null) Object.assign(saved, { [k]: s })
    if (e !== null) Object.assign(effective, { [k]: e })
    if (
      !state ||
      state.readOnly ||
      s === null ||
      (e === null && needsLive(k) && !(k === 'windowMode' && state.restart))
    )
      unavailable.push(k)
    if (state?.restart) restartRequired.push(k)
  }
  return { ...version, saved, effective, unavailable, restartRequired }
}
function needsLive(k: SettingKey) {
  // Only an explicit null binding from a successful registrar read is actionable.
  // Ordinary appearance/UI fields need the actual mounted consumer before writing.
  return !isShortcut(k)
}

/** Bind to one immutable selection. Recreate after restart from W02's trusted row and receipts. */
export function createSettingsEffects(
  port: EffectsPort,
  authority: EffectAuthority,
  selection: readonly SettingDiff[],
  receipts: readonly { ids: readonly string[]; ref?: string }[] = []
) {
  const selected = structuredClone(selection)
  const refs = new Map<string, string>()
  const completed = new Set<string>()
  for (const d of selected) {
    const receipt = receipts.find(r => r.ids.length === 1 && r.ids[0] === d.id && r.ref)
    refs.set(d.id, receipt?.ref ?? crypto.randomUUID())
    if (receipt) completed.add(d.id)
  }
  const groupFor = (d: SettingDiff) =>
    selected.filter(item => linked(d.key).some(k => item.key === k))
  const verify = (d: SettingDiff) => {
    validate(d)
    requireState(
      selected.filter(item => item.key === d.key).length === 1 &&
        selected.some(item => JSON.stringify(item) === JSON.stringify(d))
    )
  }
  function guard(group: readonly SettingDiff[], request: ExecutionRequest, restoring = false) {
    requireState(!request.signal.aborted, 'cancelled')
    requireState(request.context.mode !== 'suggest', 'denied')
    for (const d of group) {
      verify(d)
      const scope = checkScope(request.context.scope, 'settings.apply', [d.key])
      if (!scope.ok) throw new Rejected(scope.reason)
      const grant = authority.current(structuredClone(d), request, restoring)
      if (!grant.ok) throw new Rejected(grant.reason)
      const a = grant.value
      if (!a) {
        requireState(
          d.risk === 'L2' && request.context.mode === 'auto' && request.context.source !== 'cli',
          'confirmation-required'
        )
        continue
      }
      requireState(
        a.risk === d.risk &&
          a.diffIds.length === 1 &&
          a.diffIds[0] === d.id &&
          a.targetIds.length === 1 &&
          a.targetIds[0] === d.key &&
          !!request.confirmation &&
          a.planId === request.confirmation.planId &&
          a.revision === request.confirmation.revision,
        'confirmation-required'
      )
    }
  }
  async function prepare(group: readonly SettingDiff[], restoring = false) {
    const keys = linked(group[0].key)
    const live = await port.read(keys)
    const changes: Change[] = keys.map(key => {
      const d = group.find(item => item.key === key),
        state = live[key]
      requireState(
        state &&
          !state.readOnly &&
          (!needsLive(key) ||
            publicValue(key, state.effective) !== null ||
            (key === 'windowMode' && state.restart)),
        'unavailable'
      )
      if (!d) return { key, before: state, after: state }
      if (
        !restoring &&
        !isShortcut(key) &&
        !['system', 'window'].includes(describeSetting(key).category)
      )
        requireState(same(key, state.saved, state.effective))
      const old = original(d),
        target = goal(d, state.restart)
      if (restoring && key === 'windowMode' && old.effective === null && !state.restart)
        old.effective = old.saved
      const [before, after] = restoring ? [target, old] : [old, target]
      requireState(matches(key, state, before))
      return { key, before: state, after }
    })
    if (isShortcut(keys[0])) {
      const ids = changes.map(({ key, after }) =>
        [after.saved, after.effective].filter(v => v !== null).map(v => shortcutIdentity(key, v))
      )
      requireState(
        ids.every(list => list.every(Boolean)) && !ids[0].some(id => ids[1].includes(id))
      )
    }
    if (port.available) requireState(port.available(changes, restoring), 'unavailable')
    return changes
  }
  function result(
    d: SettingDiff,
    state: SettingEffect['state'],
    live?: Observation,
    why?: Refusal
  ): SettingEffect {
    const applied = state === 'applied' || state === 'restart-required'
    // W02 compares approved spellings literally after canonical equality was verified.
    // A missing registration must not be reported as an active saved shortcut.
    const value = applied
      ? d.target
      : state === 'restored' || state === 'skipped'
        ? (d.effective ?? (isShortcut(d.key) ? null : live?.saved))
        : publicValue(d.key, live?.effective)
    // Only explicit null from a successful pair read proves absence. A missing
    // observation, failed IPC or the saved preference alone cannot prove it.
    const unregistered =
      (state === 'restored' || state === 'skipped') &&
      isShortcut(d.key) &&
      d.effective === null &&
      live?.effective === null &&
      same(d.key, live.saved, d.saved)
        ? { key: d.key, saved: d.saved }
        : undefined
    return {
      diffId: d.id,
      setting: d.key,
      ...(unregistered ? { unregistered } : {}),
      state,
      actual: value == null ? null : { [d.key]: value },
      ...(applied ? { compensationRef: refs.get(d.id) } : {}),
      ...(why ? { reason: why } : {}),
    }
  }
  // Supply provenWriter only when the host can correlate the interrupted W02 call.
  // Seeing a matching target alone is not proof that this plan wrote it.
  async function inspect(
    d: SettingDiff,
    undo = false,
    provenWriter = false
  ): Promise<SettingEffect> {
    try {
      verify(d)
      const state = (await port.read([d.key]))[d.key]
      if (matches(d.key, state, original(d))) return result(d, undo ? 'restored' : 'skipped', state)
      if ((completed.has(d.id) || provenWriter) && matches(d.key, state, goal(d, state?.restart))) {
        completed.add(d.id)
        return result(d, state?.restart ? 'restart-required' : 'applied', state)
      }
      return result(d, 'manual', state, 'partial')
    } catch {
      return result(d, 'manual', undefined, 'unavailable')
    }
  }
  async function execute(
    group: readonly SettingDiff[],
    request: ExecutionRequest,
    restoring: boolean
  ) {
    const check = () => guard(group, request, restoring)
    check()
    const changes = await prepare(group, restoring)
    check()
    let failure: Refusal | undefined
    try {
      await port.write(changes, check, restoring)
    } catch (e) {
      if (e instanceof StaleEffect) throw new Rejected('conflict')
      failure = reason(e)
    }
    const read = () => port.read(changes.map(c => c.key)).catch((): Observations => ({}))
    let live = await read()
    const at = (side: 'before' | 'after') =>
      changes.every(c => matches(c.key, live[c.key], c[side]))
    if (!failure && at('after')) {
      return success(
        group.map(d => {
          if (!restoring) completed.add(d.id)
          return result(
            d,
            restoring ? 'restored' : live[d.key]?.restart ? 'restart-required' : 'applied',
            live[d.key]
          )
        })
      )
    }
    let reversed = false
    // Never replay a failed registration. Native pair replacement already attempted
    // rollback. For a split store/service write only reverse values we can attribute.
    if (
      !restoring &&
      !isShortcut(group[0].key) &&
      !at('before') &&
      changes.every(c => {
        const v = live[c.key]
        return (
          v &&
          (['saved', 'effective'] as const).every(
            k => same(c.key, v[k], c.before[k]) || same(c.key, v[k], c.after[k])
          )
        )
      })
    ) {
      try {
        const reverse = changes.map(c => ({ key: c.key, before: live[c.key]!, after: c.before }))
        await port.write(
          reverse,
          () => guard(group, { ...request, signal: new AbortController().signal }, true),
          true
        )
      } catch {
        /* report only what the final read proves */
      }
      live = await read()
      reversed = at('before')
    }
    const partial = group.map(d => {
      const state = live[d.key]
      if (!restoring && isShortcut(d.key) && at('after')) {
        // A consumer refresh can fail after registration succeeded. Return the
        // receipt so W02 can roll back this pair along with the preceding items.
        completed.add(d.id)
        return result(d, 'applied', state, failure)
      }
      if (matches(d.key, state, original(d)))
        return result(d, restoring || reversed ? 'restored' : 'failed', state, failure ?? 'failed')
      return result(d, 'manual', state, 'partial')
    })
    return {
      ok: false as const,
      reason: partial.some(p => p.state === 'manual')
        ? ('partial' as const)
        : (failure ?? ('failed' as const)),
      partial,
    }
  }
  let busy = false
  const executor: SettingsExecutor = {
    async apply(input, request) {
      if (busy) return refuse('conflict')
      busy = true
      const partial: SettingEffect[] = []
      try {
        const batch = structuredClone(input)
        requireState(batch.length && new Set(batch.map(d => d.id)).size === batch.length, 'invalid')
        guard(batch, request)
        const groups: SettingDiff[][] = []
        for (const d of batch) {
          requireState(!completed.has(d.id))
          if (groups.some(g => g.some(item => item.id === d.id))) continue
          const group = groupFor(d)
          requireState(group.every(item => batch.some(x => x.id === item.id)))
          await prepare(group)
          groups.push(group)
        }
        for (const group of groups) {
          const response = await execute(group, request, false)
          if (!response.ok) return { ...response, partial: [...partial, ...response.partial] }
          partial.push(...response.value)
        }
        return success(partial)
      } catch (e) {
        return { ok: false, reason: reason(e), partial }
      } finally {
        busy = false
      }
    },
    async compensate(ref, request) {
      if (busy) return refuse('conflict')
      const d = selected.find(item => refs.get(item.id) === ref && completed.has(item.id))
      if (!d) return refuse('missing')
      busy = true
      try {
        const group = groupFor(d)
        guard(group, request, true)
        if (!group.every(item => completed.has(item.id))) {
          const state = await inspect(d, true)
          requireState(state.state === 'restored')
          completed.delete(d.id)
          return success(state)
        }
        const response = await execute(group, request, true)
        if (!response.ok)
          return {
            ok: false,
            reason: response.reason,
            partial: response.partial.find(item => item.diffId === d.id),
          }
        completed.delete(d.id)
        return success(response.value.find(item => item.diffId === d.id)!)
      } catch (e) {
        return refuse(reason(e))
      } finally {
        busy = false
      }
    },
  }
  return {
    executor,
    inspect,
    async check(d: SettingDiff, direction: 'submit' | 'undo' = 'submit'): Promise<Result<null>> {
      try {
        verify(d)
        groupFor(d).forEach(verify)
        await prepare(groupFor(d), direction === 'undo')
        return success(null)
      } catch (e) {
        return refuse(reason(e))
      }
    },
  }
}
