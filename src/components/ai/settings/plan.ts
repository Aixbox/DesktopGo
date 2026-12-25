import {
  arr,
  bool,
  compile,
  int,
  lit,
  nullable,
  obj,
  oneOf,
  str,
  union,
  type Static,
} from '@earendil-works/pi-schema'
import {
  AI_CONTRACT_VERSION,
  success,
  type PlanRef,
  type PublicSettings,
  type Refusal,
  type SettingDiff,
  type SettingKey,
  type SettingsDraft,
} from '../contracts/index'
import {
  catalog,
  categories,
  describeSetting,
  gridKeys,
  settingDefaults,
  settingKeys,
  type Category,
} from './catalog'
import { publicValue, shortcutIdentity, wallpaperChoices, type SettingsSnapshot } from './query'

const key = oneOf(settingKeys)
const command = union([
  obj({
    op: lit('set'),
    key,
    value: union([
      bool(),
      int(),
      str({ maxLength: 200 }),
      obj({ resourceId: nullable(str({ maxLength: 200 })) }),
    ]),
  }),
  obj({ op: lit('adjust'), key, steps: int({ minimum: -100, maximum: 100 }) }),
  obj({ op: lit('reset'), key }),
  obj({ op: lit('reset-category'), category: oneOf(Object.keys(categories) as Category[]) }),
])
export const settingsPlanSchema = obj({ changes: arr(command, { minItems: 1, maxItems: 38 }) })
export type SettingChange = Static<typeof command>
const validator = compile(settingsPlanSchema)
const image = 'launchpadBackgroundImage',
  source = 'launchpadBackgroundSource',
  auto = 'autoExtractThemeColor',
  accent = 'themeAccentColor'
const shortcuts = ['launchpadShortcut', 'searchShortcut'] as const
const ordered: SettingKey[] = ['iconSize', 'titleLineCount', 'windowMode']
const has = (obj: object, k: string) => Object.prototype.hasOwnProperty.call(obj, k)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const diffId = (k: SettingKey) => `setting:${k}`
const messages = {
  invalid: [
    '请检查字段、类型、范围或快捷键格式。',
    'Check the key, type, range or shortcut format.',
  ],
  lower: [
    '已达下限或调整后会低于下限，未更改任何设置。',
    'At or below the lower limit. Nothing changed.',
  ],
  upper: [
    '已达上限或调整后会超过上限，未更改任何设置。',
    'At or above the upper limit. Nothing changed.',
  ],
  manual: [
    '请本人在设置中选择或确认，不能批量修改。',
    'Choose or confirm in Settings in person; no batch edits.',
  ],
  missing: ['请刷新设置并检查可用资源。', 'Refresh settings and check available resources.'],
  conflict: [
    '同一设置有多个目标，或联动项不一致。',
    'Duplicate targets or inconsistent linked settings.',
  ],
  shortcut: [
    '启动台与搜索快捷键冲突，需分别检查占用。',
    'Launchpad and search shortcuts conflict. Check each binding.',
  ],
  color: [
    '自动取色与手动颜色冲突，请关闭自动取色或移除手动颜色。',
    'Turn off auto extraction or omit the manual color.',
  ],
} as const
function reject(reason: Refusal, code: keyof typeof messages, key?: SettingKey) {
  const [zh, en] = messages[code]
  return {
    ok: false as const,
    reason,
    code,
    key,
    message: { zh, en },
    entry: key ? describeSetting(key).entry : undefined,
  }
}

/** Local W10 input only. Here draft.revision is the settings revision from planSettings.
 * For W02 LayoutPipeline.measure use createPlanGridReader instead. */
export function targetGrid(snapshot: SettingsSnapshot, draft: SettingsDraft) {
  if (snapshot.baseline !== draft.baseline || snapshot.revision !== draft.revision)
    return { ok: false as const, reason: 'conflict' as const }
  const settings: Partial<Pick<PublicSettings, (typeof gridKeys)[number]>> = {}
  const unobserved: SettingKey[] = []
  for (const k of gridKeys) {
    const observed = publicValue(k, snapshot.effective?.[k])
    if (!has(draft.target, k) && observed === null) unobserved.push(k)
    const value = publicValue(k, draft.target[k] ?? observed ?? snapshot.saved[k])
    if (value === null) return reject('missing', 'missing', k)
    Object.assign(settings, { [k]: value })
  }
  return success({ settings, unobserved, remeasure: gridKeys.filter(k => has(draft.target, k)) })
}

/**
 * Bind once when W02 starts the plan from the original W04 settings snapshot. W02 builds
 * a new SettingsDraft carrying the plan revision on each edit. Supply its measure(draft,ref)
 * arguments and the independently tracked live PlanRef. Check again after awaiting W10;
 * discard stale measurements. Never take a new settings version from a later plan edit.
 */
export function createPlanGridReader(
  original: Pick<SettingsSnapshot, 'baseline' | 'revision'>,
  planId: string
) {
  const { baseline, revision } = original
  return (snapshot: SettingsSnapshot, draft: SettingsDraft, ref: PlanRef, current: PlanRef) => {
    if (
      !planId ||
      !baseline ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      draft.baseline !== baseline ||
      ref.planId !== planId ||
      current.planId !== planId ||
      !Number.isSafeInteger(ref.revision) ||
      ref.revision < 1 ||
      draft.revision !== ref.revision ||
      current.revision !== ref.revision
    )
      return { ok: false as const, reason: 'conflict' as const }
    return targetGrid(snapshot, { ...draft, revision })
  }
}

/** Resolve possible reads and linked writes before consulting the host snapshot. */
export function settingTargets(changes: readonly SettingChange[]) {
  const ids = new Set<SettingKey>()
  for (const change of changes) {
    const keys =
      change.op === 'reset-category'
        ? settingKeys.filter(k => catalog[k][0] === change.category)
        : [change.key]
    for (const k of keys) {
      ids.add(k)
      if (k === image || k === source) {
        ids.add(image).add(source)
        if (change.op === 'set') ids.add(auto).add(accent)
      }
      if (k === accent && change.op === 'set') ids.add(auto)
      if (k === 'launchpadShortcut' || k === 'searchShortcut')
        ids.add('launchpadShortcut').add('searchShortcut')
      if (catalog[k][0] === 'window') ids.add('windowStyle')
    }
  }
  return [...ids]
}

/** Pure draft, never an approval. W02 must preserve atomic groups and recheck the host baseline. */
export function planSettings(snapshot: SettingsSnapshot, changes: readonly SettingChange[]) {
  if (
    !validator.check({ changes }) ||
    !snapshot.baseline ||
    !Number.isSafeInteger(snapshot.revision) ||
    snapshot.revision < 1
  )
    return reject('invalid', 'invalid')
  const proposed = new Map<SettingKey, unknown>()
  const resets = new Set<SettingKey>()
  const saved = (k: SettingKey) => publicValue(k, snapshot.saved[k])
  for (const change of changes) {
    const keys =
      change.op === 'reset-category'
        ? settingKeys.filter(k => catalog[k][0] === change.category)
        : [change.key]
    if (!keys.length) return reject('protected', 'manual')
    for (const k of keys) {
      const info = describeSetting(k)
      if (info.preview === 'none') return reject('confirmation-required', 'manual', k)
      if (proposed.has(k)) return reject('conflict', 'conflict', k)
      if (change.op === 'set') proposed.set(k, change.value)
      else if (change.op === 'adjust') {
        const current = saved(k),
          rule = info.range
        if (current === null) return reject('missing', 'missing', k)
        if (!change.steps || typeof rule === 'string') return reject('invalid', 'invalid', k)
        if ('min' in rule && typeof current === 'number') {
          const value = current + rule.step * change.steps
          if (value < rule.min || value > rule.max)
            return reject('invalid', value < rule.min ? 'lower' : 'upper', k)
          proposed.set(k, value)
        } else if (ordered.includes(k) && Array.isArray(rule)) {
          const index = rule.indexOf(current) + change.steps
          if (index < 0 || index >= rule.length)
            return reject('invalid', index < 0 ? 'lower' : 'upper', k)
          proposed.set(k, rule[index])
        } else return reject('invalid', 'invalid', k)
      } else {
        resets.add(k)
        proposed.set(k, settingDefaults[k])
      }
    }
  }
  const affected = new Set(proposed.keys())
  const groups: SettingKey[][] = []
  const wallpaper = proposed.has(image) || proposed.has(source)
  let extracted = false
  if (wallpaper) {
    affected.add(image)
    affected.add(source)
    const value = proposed.get(image)
    if (proposed.has(image) && (!value || typeof value !== 'object' || !('resourceId' in value)))
      return reject('invalid', 'invalid', image)
    const choices = [
      ...wallpaperChoices(snapshot),
      { resourceId: null, source: '', accentColor: null },
    ]
    const matches = choices.filter(r =>
      proposed.has(image)
        ? r.resourceId === (value as { resourceId: string | null }).resourceId
        : r.source === proposed.get(source)
    )
    if (matches.length !== 1) return reject('unavailable', 'missing', image)
    const ref = matches[0]
    if (proposed.has(source) && proposed.get(source) !== ref.source)
      return reject('conflict', 'conflict', source)
    proposed.set(image, { resourceId: ref.resourceId })
    proposed.set(source, ref.source)
    // Restoring wallpaper defaults must not reset or recolor a separate category.
    if (
      ref.resourceId &&
      !resets.has(image) &&
      !resets.has(source) &&
      !same(saved(image), proposed.get(image))
    ) {
      affected.add(auto)
      const extract = proposed.get(auto) ?? saved(auto)
      if (extract === null) return reject('missing', 'missing', auto)
      if (extract === true) {
        if (proposed.has(accent)) return reject('conflict', 'color', accent)
        if (ref.accentColor) {
          proposed.set(accent, ref.accentColor)
          affected.add(accent)
          extracted = true
        }
      }
    }
    groups.push(extracted ? [image, source, accent] : [image, source])
  }
  if (proposed.has(accent) && !extracted && !resets.has(accent)) {
    if (proposed.has(auto) && proposed.get(auto) !== false)
      return reject('conflict', 'color', accent)
    // Keep future wallpaper changes from silently overriding a requested manual accent.
    proposed.set(auto, false)
    affected.add(auto)
    groups.push([auto, accent])
  }
  if (shortcuts.some(k => proposed.has(k))) {
    const ids = shortcuts.map(k => {
      affected.add(k)
      return shortcutIdentity(k, proposed.get(k) ?? saved(k))
    })
    if (ids.some(id => !id)) return reject('invalid', 'invalid', shortcuts[ids.indexOf(null)])
    if (ids[0] === ids[1]) return reject('conflict', 'shortcut', 'searchShortcut')
    for (const [i, k] of shortcuts.entries()) {
      const other = shortcuts[1 - i]
      if (
        proposed.has(k) &&
        !proposed.has(other) &&
        ids[i] === shortcutIdentity(other, snapshot.effective?.[other])
      )
        return reject('conflict', 'shortcut', k)
    }
    groups.push([...shortcuts])
  }
  if (
    proposed.has('windowMode') ||
    proposed.has('desktopTileEnabled') ||
    proposed.has('windowPersistent')
  ) {
    affected.add('windowStyle')
    if ((proposed.get('windowStyle') ?? saved('windowStyle')) !== 'default')
      return reject('conflict', 'conflict', 'windowStyle')
  }
  const target: Partial<PublicSettings> = {}
  const diffs: SettingDiff[] = []
  const order: SettingKey[] = [
    'launchpadGridViewMode',
    'windowStyle',
    'windowPersistent',
    'desktopTileEnabled',
    'windowMode',
    'dockEnabled',
    'iconSize',
    auto,
    image,
    source,
  ]
  for (const k of new Set([...order, ...proposed.keys()])) {
    if (!proposed.has(k)) continue
    if (snapshot.unavailable?.includes(k)) return reject('unavailable', 'missing', k)
    const before = saved(k),
      next = publicValue(k, proposed.get(k))
    if (before === null) return reject('missing', 'missing', k)
    if (next === null) {
      const rule = catalog[k][2]
      const value = proposed.get(k)
      if (typeof value === 'number' && typeof rule === 'object' && 'min' in rule)
        return reject('invalid', value < rule.min ? 'lower' : 'upper', k)
      return reject('invalid', 'invalid', k)
    }
    const { risk, preview, dependencies } = describeSetting(k)
    const effective = publicValue(k, snapshot.effective?.[k])
    const matchesTarget = (value: unknown) =>
      same(value, next) ||
      (catalog[k][2] === 'shortcut' && shortcutIdentity(k, value) === shortcutIdentity(k, next))
    // Saved system preferences can drift from their registrations. An explicit retry
    // is still a separately confirmed effect, not a successful no-op.
    const retry =
      catalog[k][0] === 'system' &&
      effective !== null &&
      !matchesTarget(effective) &&
      !snapshot.restartRequired?.includes(k)
    if (matchesTarget(before) && !retry) continue
    const deps: SettingKey[] = [...dependencies]
    if (extracted && k === accent) deps.push(image, source)
    const dependsOn = deps.filter(d => has(target, d)).map(diffId)
    Object.assign(target, { [k]: next })
    // publicValue has checked all three values against the same key's rule.
    diffs.push({
      id: diffId(k),
      kind: 'setting',
      key: k,
      saved: before,
      effective,
      target: next,
      risk,
      preview,
      recovery: risk === 'L3' ? 'compensate' : 'undo',
      dependsOn,
    } as SettingDiff)
  }
  const draft: SettingsDraft = {
    version: AI_CONTRACT_VERSION,
    baseline: snapshot.baseline,
    revision: snapshot.revision,
    target,
    diffs,
  }
  return success({
    draft,
    affected: [...affected],
    remeasure: gridKeys.filter(k => has(target, k)),
    restartRequired: diffs.filter(d => snapshot.restartRequired?.includes(d.key)).map(d => d.key),
    atomicGroups: groups
      .map(g => g.filter(k => has(target, k)).map(diffId))
      .filter(g => g.length > 1),
    separateConfirmations: diffs.filter(d => d.risk === 'L3').map(d => d.id),
  })
}
