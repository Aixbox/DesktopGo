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
const options = {
  ...matching,
  defaultFilter: opt(filter),
  rememberLastFilter: opt(bool()),
  autoSelectFirst: opt(bool()),
  openOnDoubleClick: opt(bool()),
  openOnEnter: opt(bool()),
  liveOnType: opt(bool()),
  debounceMs: opt(int({ minimum: 50, maximum: 500 })),
}
export const preferenceKeys = Object.keys(options) as SearchPreferenceKey[]
export const preferenceSchema = obj(options)
export const querySchema = obj({
  keyword: str({ minLength: 1, maxLength: 160 }),
  filters: opt(arr(filter, { minItems: 1, maxItems: 8 })),
  offset: opt(int({ minimum: 0, maximum: 100000 })),
  ...matching,
})
export type QueryOptions = Static<typeof querySchema>
export type Preferences = Partial<Pick<SearchSettings, SearchPreferenceKey>>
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
    matchPath: s.matchPath,
    matchCase: s.matchCase,
    wholeWord: !s.regex && s.matchWholeWord,
    sort: s.sortBy,
    offset: args.offset ?? 0,
    limit: s.maxResultsPerPage,
  })
}

const validator = compile(preferenceSchema)
export function preferenceDiff(
  before: Preferences,
  after: Preferences,
  id = `search-save:${crypto.randomUUID()}`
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
