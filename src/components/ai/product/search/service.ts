import { invoke } from '@tauri-apps/api/core'
import {
  commitSearchPreferences,
  readSearchPreferences,
  type SearchPreferenceKey,
} from '../../../../lib/search/settings'
import { rankSearchPageItems } from '../../../../lib/search/relevance'
import { buildSearchPriorityRules } from '../../../../lib/search/priority'
import type { SearchHit, SearchPage, SearchQuery } from '../../../../lib/search/types'
import { refuse, success, type OperationContext, type Result } from '../../contracts/index'
import type { ActionDiff } from '../../plans/index'
import { buildLocalQuery, type QueryOptions } from './options'

interface LocalPage {
  page: SearchPage
  version: string
  identities: string[]
  challenge: string | null
}
export const searchService = {
  preferences: readSearchPreferences,
  commit: commitSearchPreferences,
  page: (query: SearchQuery, forApproval: boolean) =>
    invoke<LocalPage>('search_local_page', { query, forApproval }),
  open: (query: SearchQuery, index: number, nonce: string) =>
    invoke<string | null>('open_local_result', { query, index, nonce }),
  cancel: (query: SearchQuery, index: number, nonce: string) =>
    invoke<void>('open_local_result', { query, index, nonce, cancel: true }),
}
export type SearchService = typeof searchService
export interface SearchRow {
  id: string
  name: string
  path: string
  kind: 'folder' | 'application' | 'document' | 'unsupported'
  ambiguous: boolean
}
export interface SearchView {
  pageId: string
  rows: SearchRow[]
  more: boolean
  offset: number
  expiresAt: number
}
export type Visible = (hit: Readonly<SearchHit>, context: OperationContext) => boolean
export type PreferenceKey = SearchPreferenceKey
const kindOf = (h: SearchHit): SearchRow['kind'] =>
  h.isFolder
    ? 'folder'
    : /\.exe$/i.test(h.name)
      ? 'application'
      : /\.(txt|pdf|png|jpe?g|bmp|webp|mp3|mp4|docx|xlsx|pptx)$/i.test(h.name)
        ? 'document'
        : 'unsupported'

export function owner(context: OperationContext) {
  const { sessionId, taskId, callerId, source, authorizationVersion, baseline, mode } = context
  return JSON.stringify([sessionId, taskId, callerId, source, authorizationVersion, baseline, mode])
}
export async function fetchLocal(
  service: SearchService,
  visible: Visible,
  context: OperationContext,
  args: QueryOptions,
  approval = false
) {
  const { settings } = await service.preferences()
  const result = buildLocalQuery(args, settings)
  if (!result.ok) return result
  const query = result.value
  const { page, version, identities, challenge } = await service.page(query, approval)
  if (
    page.runtimeState !== 'installed_ready' ||
    page.provider !== 'installed' ||
    !version ||
    page.items.length !== identities.length ||
    page.offset !== query.offset ||
    page.limit !== query.limit
  )
    return refuse('unavailable')
  const allowed = page.items.filter(
    (hit, i) => identities[i] && visible(Object.freeze({ ...hit }), context) === true
  )
  const { items } = rankSearchPageItems(
    allowed,
    { queryKeyword: args.keyword, queryOptions: query },
    buildSearchPriorityRules(settings.bestMatchFolders)
  )
  const label = (h: SearchHit) => h.name.normalize('NFKC').toLowerCase()
  const rows: SearchRow[] = items.map(hit => ({
    id: `search-result:${crypto.randomUUID()}`,
    name: hit.name,
    path: hit.path,
    kind: kindOf(hit),
    ambiguous: items.some(other => hit !== other && label(hit) === label(other)),
  }))
  const view: SearchView = {
    pageId: crypto.randomUUID(),
    rows,
    more: page.hasMore,
    offset: page.offset,
    expiresAt: Date.now() + 120000,
  }
  const indices = items.map(h => page.items.indexOf(h))
  const fingerprint = JSON.stringify([version, query, indices, indices.map(i => identities[i])])
  return success({ view, indices, query, challenge, fingerprint })
}

type Page = Extract<Awaited<ReturnType<typeof fetchLocal>>, { ok: true }>['value']
export interface Session {
  page: Page
  args: QueryOptions
  owner: string
  signal: AbortSignal
  choice?: { diff: ActionDiff; position: number }
}

/** Only a trusted local row click may create the candidate. No path, index or
 * launch instruction is accepted in any model-facing schema. */
export function select(session: Session, rowId: string): Result<ActionDiff> {
  const position = session.page.view.rows.findIndex(row => row.id === rowId)
  const row = session.page.view.rows[position]
  if (!row || row.kind === 'unsupported') return refuse('denied')
  const diff: ActionDiff = {
    id: `search-open:${crypto.randomUUID()}`,
    kind: 'action',
    capabilityId: 'search.open',
    capabilityVersion: 1,
    dependsOn: [],
    targetIds: ['search.local', row.id],
    risk: 'L3',
    preview: 'description',
    recovery: 'none',
    before: 'closed-or-unknown',
    after: `open-once:${row.kind}`,
  }
  session.choice = { position, diff }
  return success(structuredClone(diff))
}
