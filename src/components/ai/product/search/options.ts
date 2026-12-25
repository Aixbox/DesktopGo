import {
  arr,
  bool,
  compile,
  int,
  obj,
  oneOf,
  opt,
  str,
  type Static,
} from '@earendil-works/pi-schema'
import { SEARCH_FILTERS, buildSearchKeyword } from '../../../../lib/search/filters'
import { SEARCH_SORT_OPTIONS } from '../../../../lib/search/sorts'
import type { SearchPreferenceKey, SearchSettings } from '../../../../lib/search/settings'
import type { SearchQuery } from '../../../../lib/search/types'
import { refuse, success, type Result } from '../../contracts/index'
import type { ActionDiff } from '../../plans/index'

const filter = oneOf(SEARCH_FILTERS.map(f => f.value))
const matching = {
  matchCase: opt(bool()),
  matchPath: opt(bool()),
  regex: opt(bool()),
  matchWholeWord: opt(bool()),
  sortBy: opt(oneOf(SEARCH_SORT_OPTIONS.map(s => s.value))),
  maxResultsPerPage: opt(int({ minimum: 10, maximum: 200 })),
}
const behavior = {
  defaultFilter: opt(filter),
  rememberLastFilter: opt(bool()),
  autoSelectFirst: opt(bool()),
  openOnDoubleClick: opt(bool()),
  openOnEnter: opt(bool()),
  liveOnType: opt(bool()),
  debounceMs: opt(int({ minimum: 50, maximum: 500 })),
}
const options = { ...matching, ...behavior }
export const preferenceKeys = Object.keys(options) as SearchPreferenceKey[]
// Keep the persisted key and authorization target canonical. Only the Pi wire
// schema uses an alias: W01 correctly rejects any property containing `path`.
const { matchPath: includeFoldersInMatch, ...publicMatching } = matching
export const preferenceSchema = obj({ ...publicMatching, ...behavior, includeFoldersInMatch })
export const querySchema = obj({
  keyword: str({ minLength: 1, maxLength: 160 }),
  filters: opt(arr(filter, { minItems: 1, maxItems: 8 })),
  offset: opt(int({ minimum: 0, maximum: 100000 })),
  ...publicMatching,
  includeFoldersInMatch,
})
export type QueryOptions = Static<typeof querySchema>
export type Preferences = Partial<Pick<SearchSettings, SearchPreferenceKey>>
export type PublicPreferences = Static<typeof preferenceSchema>
export function toInternal({ includeFoldersInMatch, ...rest }: PublicPreferences): Preferences {
  return includeFoldersInMatch === undefined ? rest : { ...rest, matchPath: includeFoldersInMatch }
}
export function toPublic({ matchPath, ...rest }: Preferences): PublicPreferences {
  return matchPath === undefined ? rest : { ...rest, includeFoldersInMatch: matchPath }
}
export const keys = (values: Preferences) =>
  preferenceKeys.filter(k => Object.prototype.hasOwnProperty.call(values, k))
export const settingIds = (values: Preferences) => keys(values).map(k => `search.${k}`)
export const pick = (s: SearchSettings, fields = preferenceKeys) =>
  Object.fromEntries(fields.map(k => [k, s[k]])) as Preferences

export function buildLocalQuery(args: QueryOptions, settings: SearchSettings): Result<SearchQuery> {
  const keyword = args.keyword.trim()
  const filters = args.filters ?? [settings.defaultFilter]
  const s = { ...settings, ...args }
  if (
    !keyword ||
    /[\p{Cc}"<>]/u.test(keyword) ||
    (!s.regex && /[:|!]/u.test(keyword)) ||
    new Set(filters).size !== filters.length ||
    (filters.includes('all') && filters.length > 1) ||
    (s.regex && args.matchWholeWord)
  )
    return refuse('invalid')
  // Everything's global regex flag would also interpret the type prefixes as regex.
  // Restrict the regex to the user term instead when combining it with a filter.
  const prefix = filters.map(f => buildSearchKeyword('', f))
  const group = prefix.length === 1 ? prefix[0] : `<${prefix.join('|')}>`
  const term = s.regex && group ? `regex:"${keyword}"` : keyword
  return success({
    keyword: [group, term].filter(Boolean).join(' '),
    regex: s.regex && !group,
    matchPath: args.includeFoldersInMatch ?? settings.matchPath,
    matchCase: s.matchCase,
    wholeWord: !s.regex && s.matchWholeWord,
    sort: s.sortBy,
    offset: args.offset ?? 0,
    limit: s.maxResultsPerPage,
  })
}

const validator = compile(obj(options))
const publicValidator = compile(preferenceSchema)
export function preferenceDiff(
  before: Preferences,
  after: Preferences,
  id: string = `search-save:${crypto.randomUUID()}`
): ActionDiff {
  return {
    id,
    kind: 'action',
    capabilityId: 'search.save',
    capabilityVersion: 1,
    dependsOn: [],
    targetIds: settingIds(after),
    before: JSON.stringify(before),
    after: JSON.stringify(after),
    risk: 'L2',
    preview: 'description',
    recovery: 'undo',
  }
}

// No native setting names in serialized summaries or object IDs sent to Pi.
const publicId = (id: string) => (id === 'search.matchPath' ? 'search.includeFoldersInMatch' : id)
export function publicDiff(before: Preferences, after: Preferences): ActionDiff {
  const diff = preferenceDiff(before, after)
  return {
    ...diff,
    targetIds: diff.targetIds.map(publicId),
    before: JSON.stringify(toPublic(before)),
    after: JSON.stringify(toPublic(after)),
  }
}

/** Convert only the trusted registry's own successful output, never assistant text.
 * W02 validates the real IDs and the approved revision before committing. */
export function toSearchPlan({
  changes,
}: {
  changes: readonly ActionDiff[]
}): Result<{ changes: ActionDiff[] }> {
  if (!changes.length) return success({ changes: [] })
  if (changes.length !== 1) return refuse('invalid')
  try {
    const [d] = changes
    const before: unknown = JSON.parse(d.before),
      after: unknown = JSON.parse(d.after)
    if (
      !publicValidator.check(before) ||
      !publicValidator.check(after) ||
      !/^search-save:[a-f0-9-]{36}$/.test(d.id)
    )
      return refuse('invalid')
    const diff = preferenceDiff(toInternal(before), toInternal(after), d.id)
    if (
      !parseDiff(diff) ||
      d.capabilityId !== diff.capabilityId ||
      d.capabilityVersion !== diff.capabilityVersion ||
      d.risk !== diff.risk ||
      JSON.stringify(d.targetIds) !== JSON.stringify(diff.targetIds.map(publicId))
    )
      return refuse('invalid')
    return success({ changes: [diff] })
  } catch {
    return refuse('invalid')
  }
}

// All stored values are public, typed primitives. No raw settings, paths or command strings.
export function parseDiff(d: ActionDiff) {
  try {
    const before: unknown = JSON.parse(d.before),
      after: unknown = JSON.parse(d.after)
    if (
      !validator.check(before) ||
      !validator.check(after) ||
      !keys(after).length ||
      !d.id.startsWith('search-save:') ||
      Object.keys(before).length !== keys(after).length ||
      !keys(after).every(
        k => Object.prototype.hasOwnProperty.call(before, k) && before[k] !== after[k]
      ) ||
      JSON.stringify(settingIds(after)) !== JSON.stringify(d.targetIds)
    )
      return null
    return { before, after }
  } catch {
    return null
  }
}
