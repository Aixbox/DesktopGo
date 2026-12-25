import type { PublicSettings, SettingKey } from '../contracts/index'
import { SETTINGS_SEARCH_CATALOG } from '../../settings/settingsSearchCatalog'
import { BUILTIN_WALLPAPERS } from '../../../lib/builtinWallpapers'
import { normalizeThemeAccentColor } from '../../../lib/appearancePolicy'
import {
  catalog,
  catalogKeys,
  describeSetting,
  settingDefaults,
  type Category,
  type CatalogKey,
} from './catalog'

export interface WallpaperRef {
  resourceId: string
  source: string
  /** Local extraction result; null means extraction was unavailable. */
  accentColor?: string | null
}
export interface SettingsSnapshot {
  baseline: string
  revision: number
  saved: Readonly<Partial<PublicSettings>>
  effective?: Readonly<Partial<PublicSettings>>
  /** Host-authorized references only. Packaged wallpapers are available offline. */
  wallpapers?: readonly WallpaperRef[]
  unavailable?: readonly SettingKey[]
  restartRequired?: readonly SettingKey[]
}
const builtinRefs = BUILTIN_WALLPAPERS.map(({ id }) => ({
  resourceId: `builtin:${id}`,
  source: `builtin:${id}`,
}))
const sourceValid = (s: unknown) =>
  typeof s === 'string' &&
  (s === '' ||
    s === 'custom' ||
    /^bing:(?:OHR\.)?[\w-]{1,128}$/.test(s) ||
    builtinRefs.some(r => r.source === s))
const handleValid = (s: unknown) =>
  typeof s === 'string' &&
  !/^[a-z]:/i.test(s) &&
  /^[a-zA-Z0-9_-]{1,64}(?::[a-zA-Z0-9_-]{1,128})?$/.test(s)
export function wallpaperChoices(snapshot: SettingsSnapshot): WallpaperRef[] {
  const refs = new Map<string, WallpaperRef>(builtinRefs.map(r => [r.resourceId, r]))
  for (const { resourceId, source, accentColor } of snapshot.wallpapers ?? []) {
    if (!handleValid(resourceId) || !sourceValid(source) || !source) continue
    if (
      (resourceId.startsWith('builtin:') || source.startsWith('builtin:')) &&
      source !== resourceId
    )
      continue
    refs.set(resourceId, {
      resourceId,
      source,
      accentColor: typeof accentColor === 'string' ? normalizeThemeAccentColor(accentColor) : null,
    })
  }
  return [...refs.values()]
}

// Mirrors global-hotkey 0.7 aliases for equality; the native registrar remains authoritative.
const aliases: Record<string, string> = {
  control: 'ctrl',
  option: 'alt',
  cmd: 'super',
  command: 'super',
  esc: 'escape',
  pausebreak: 'pause',
  mediatrackprev: 'mediatrackprevious',
  '`': 'backquote',
  '\\': 'backslash',
  '[': 'bracketleft',
  ']': 'bracketright',
  ',': 'comma',
  '=': 'equal',
  '-': 'minus',
  '.': 'period',
  "'": 'quote',
  ';': 'semicolon',
  '/': 'slash',
}
export function shortcutIdentity(key: SettingKey, input: unknown) {
  if (typeof input !== 'string' || input.length > 100) return null
  const parts = input
    .toLowerCase()
    .split('+')
    .map(s => {
      const token = s.trim().replace(/^(cmd|command)or(ctrl|control)$/, 'ctrl')
      return Object.prototype.hasOwnProperty.call(aliases, token) ? aliases[token] : token
    })
  if (/^(ctrl|control)\s*\+\s*(ctrl|control)$/i.test(input.trim()) && key === 'searchShortcut')
    return 'ctrl+ctrl'
  const main = parts
    .pop()
    ?.replace(/^key([a-z])$/, '$1')
    .replace(/^digit(\d)$/, '$1')
    .replace(/^arrow(up|down|left|right)$/, '$1')
    .replace(/^audiovolume/, 'volume')
    .replace(/^numpad(?!lock)/, 'num')
    .replace(/^numplus$/, 'numadd')
  if (
    !parts.length ||
    new Set(parts).size !== parts.length ||
    parts.some(s => !['ctrl', 'alt', 'shift', 'super'].includes(s))
  )
    return null
  if (
    !main ||
    !/^([a-z0-9]|f([1-9]|1\d|2[0-4])|backquote|backslash|bracket(left|right)|pause|comma|equal|minus|period|quote|semicolon|slash|backspace|capslock|enter|space|tab|delete|end|home|insert|page(down|up)|printscreen|scrolllock|down|up|left|right|num(lock|\d|add|decimal|divide|enter|equal|multiply|subtract)|escape|volume(down|up|mute)|media(play|pause|playpause|stop|tracknext|trackprevious))$/.test(
      main
    )
  )
    return null
  return [...parts.sort(), main].join('+')
}

/** Allow-list even host snapshots: never spread a directory, an image or a custom entry into results. */
export function publicValue(key: SettingKey, value: unknown): PublicSettings[SettingKey] | null {
  const rule = catalog[key][2]
  if (rule === 'personal') return null
  if (rule === 'directory') {
    if (typeof value === 'string') return { configured: !!value.trim() }
    if (
      value &&
      typeof value === 'object' &&
      'configured' in value &&
      typeof value.configured === 'boolean'
    )
      return { configured: value.configured }
    return null
  }
  if (rule === 'resource') {
    if (value && typeof value === 'object' && 'resourceId' in value) {
      const id = value.resourceId
      if (id === null || handleValid(id)) return { resourceId: id as string | null }
    }
    if (value === '') return { resourceId: null }
    const builtin = BUILTIN_WALLPAPERS.find(b => b.src === value)
    return builtin ? { resourceId: `builtin:${builtin.id}` } : null
  }
  if (rule === 'source') return sourceValid(value) ? (value as string) : null
  if (rule === 'color')
    return typeof value === 'string' ? (value === '' ? '' : normalizeThemeAccentColor(value)) : null
  if (rule === 'shortcut') return shortcutIdentity(key, value) ? (value as string).trim() : null
  if (typeof rule === 'string') return null
  if ('min' in rule)
    return typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= rule.min &&
      value <= rule.max
      ? value
      : null
  return rule.find(v => v === value) ?? null
}
export interface SettingsQuery {
  query?: string
  category?: Category
  offset?: number
  limit?: number
}
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s?？_-]+/g, '')
    .replace(/图标(?:调|变|改|弄)(小|大)/g, '图标$1')
function matchScore(q: string, terms: readonly string[]) {
  if (!q) return 1
  return Math.max(
    0,
    ...terms
      .map(normalize)
      .map(t =>
        t === q ? 1000 : t.includes(q) ? 100 : t.length >= 2 && q.includes(t) ? t.length : 0
      )
  )
}
export function searchSettingKeys(
  { query = '', category, offset = 0, limit = 8 }: SettingsQuery,
  allowed: readonly string[] = catalogKeys
) {
  const q = normalize(query)
  const hits = catalogKeys
    .filter(k => allowed.includes(k) && (!category || catalog[k][0] === category))
    .map(key => {
      const d = describeSetting(key)
      return {
        key,
        score: matchScore(q, [
          key,
          d.name,
          d.englishName,
          d.category,
          ...d.categoryNames,
          ...d.aliases,
        ]),
      }
    })
    .filter(h => h.score)
    .sort((a, b) => b.score - a.score)
  return { keys: hits.slice(offset, offset + limit).map(h => h.key), total: hits.length }
}
const navigationAliases: Record<string, string[]> = {
  'ai-provider': ['模型服务商', '模型配置', 'provider'],
  'default-sort': ['结果排序', '搜索排序', 'sort results'],
  'best-match-folders': ['常用目录'],
  'match-path': ['搜索匹配方式', '匹配方式', 'matching'],
}
function links(query: string) {
  const q = normalize(query)
  if (!q) return []
  return SETTINGS_SEARCH_CATALOG.filter(s => s.key === 'search' || s.key === 'ai')
    .flatMap(s =>
      s.settings.map(i => ({
        score: matchScore(q, [
          i.label,
          i.englishLabel,
          ...i.keywords,
          ...(navigationAliases[i.id] ?? []),
        ]),
        link: {
          section: s.key,
          id: i.id,
          name: i.label,
          englishName: i.englishLabel,
          handling: 'open-settings',
        },
      }))
    )
    .filter(hit => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map(hit => hit.link)
}
export function querySettings(
  snapshot: SettingsSnapshot,
  query: SettingsQuery = {},
  allowed?: readonly string[]
) {
  const { keys, total } = searchSettingKeys(query, allowed)
  const items = keys.map((key: CatalogKey) => {
    const info = describeSetting(key)
    if (key === 'onboardingPending')
      return { ...info, saved: null, effective: null, defaultValue: null, status: 'private' }
    if (key === 'hiddenIconsEntryAppearance') {
      const status = (v: unknown) =>
        v && typeof v === 'object' ? { customized: Object.keys(v).length > 0 } : null
      return {
        ...info,
        saved: status(snapshot.saved[key]),
        effective: status(snapshot.effective?.[key]),
        defaultValue: { customized: false },
        status: 'in-person',
      }
    }
    const saved = publicValue(key, snapshot.saved[key])
    const effective = publicValue(key, snapshot.effective?.[key])
    const restartRequired = snapshot.restartRequired?.includes(key) ?? false
    return {
      ...info,
      saved,
      effective,
      defaultValue: structuredClone(settingDefaults[key]),
      restartRequired,
      status: snapshot.unavailable?.includes(key)
        ? 'unavailable'
        : effective === null
          ? 'unknown'
          : restartRequired && JSON.stringify(effective) !== JSON.stringify(saved)
            ? 'restart-required'
            : 'observed',
      ...(['resource', 'source'].includes(String(info.range))
        ? {
            choices: wallpaperChoices(snapshot).map(({ resourceId, source }) => ({
              resourceId,
              source,
            })),
          }
        : {}),
    }
  })
  return structuredClone({ items, total, links: query.category ? [] : links(query.query ?? '') })
}
