import { obj } from '@earendil-works/pi-schema'
import { SEARCH_FILTERS } from '../../../../lib/search/filters'
import { SEARCH_SORT_OPTIONS } from '../../../../lib/search/sorts'
import {
  checkScope,
  refuse,
  success,
  type Authority,
  type AuthorizationCheck,
  type CapabilityInfo,
  type CapabilityRegistry,
  type ExecutionRequest,
  type OperationContext,
  type Result,
} from '../../contracts/index'
import type { ActionDiff, ActionEffect, ActionExecutor, PlanHost } from '../../plans/index'
import {
  keys,
  parseDiff,
  pick,
  publicDiff,
  toInternal,
  toPublic,
  preferenceKeys,
  preferenceSchema,
  querySchema,
  settingIds,
} from './options'
import {
  fetchLocal,
  owner,
  searchService,
  select,
  type SearchService,
  type SearchView,
  type Session,
  type Visible,
} from './service'

const base = {
  version: 1,
  aliases: ['本地搜索', 'Everything', 'local search', '搜索筛选', '结果排序', '匹配方式'],
  objectTypes: ['search-preference'],
  dependencies: [],
  previewable: false,
  recoverable: false,
} as const
export const searchCapabilities = {
  read: {
    ...base,
    id: 'search.preferences',
    description: '本地搜索配置和选项 / Local search preferences and choices',
    risk: 'L0',
  },
  query: {
    ...base,
    id: 'search.local',
    description:
      '临时搜索本地文件，仅在本机显示。应用和文件夹用 filters: executables,folders / Temporary local search. Results stay on this device. Never launches.',
    objectTypes: ['local-index'],
    risk: 'L0',
  },
  plan: {
    ...base,
    id: 'search.plan',
    description:
      '预览永久搜索设置，须另行批准 / Preview persistent search preferences, approval required',
    dependencies: ['search.preferences'],
    risk: 'L1',
    previewable: true,
  },
  save: {
    ...base,
    id: 'search.save',
    description: '确认保存搜索偏好 / Approve search preferences',
    dependencies: ['search.plan'],
    risk: 'L2',
    recoverable: true,
    previewable: true,
  },
  open: {
    ...base,
    id: 'search.open',
    description: '本人选择后单独确认打开一次 / Open one manually selected local target',
    aliases: ['启动', '打开第一个结果', 'open result'],
    objectTypes: ['search-result'],
    dependencies: ['search.local'],
    risk: 'L3',
    previewable: true,
  },
} as const satisfies Record<string, CapabilityInfo>
export const searchCoverage = Object.values(searchCapabilities).map(c => ({
  id: c.id,
  version: c.version,
  ui: 'SearchWindow / SearchSettingsPanel / SearchResultCard',
  ai: c.risk === 'L2' || c.risk === 'L3' ? 'plan-only' : 'registry',
  external: 'DesktopGo CLI',
  authorization: c.risk,
  priority: 'P1',
  test: 'APP-01',
  gap: c.risk === 'L3' ? 'Local selection and native confirmation required' : null,
}))

export interface SearchHost {
  authority: Authority
  /** Must exclude protected library items and paths outside the local search grant. */
  visible: Visible
  /** Local UI only. Never serialize this view into chat, history, telemetry or CLI. */
  show(view: SearchView | null): void
}
const local = ['search.local']
const readTargets = preferenceKeys.map(k => `search.${k}`)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const receiptPrefix = 'search-undo:'
const manual = (d: ActionDiff): Result<ActionEffect> => ({
  ok: false,
  reason: 'partial',
  partial: { state: 'manual', diffId: d.id, reason: 'partial' },
})

/** One instance per trusted chat window, shared by its registry and W02 host.
 * Only the first three operations are tools. W02 owns approval, journal and replay. */
export function registerSearchCapabilities(
  registry: CapabilityRegistry,
  host: SearchHost,
  service: SearchService = searchService
) {
  let session: Session | undefined
  let inFlight: Session | undefined
  let cancelVote: (() => void) | undefined
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function close() {
    generation++
    cancelVote?.()
    clearTimeout(timer)
    if (session) {
      session.signal.removeEventListener('abort', close)
      session = undefined
      host.show(null)
    }
  }
  function valid(
    request: ExecutionRequest,
    capability: CapabilityInfo,
    targetIds: readonly string[],
    args: unknown
  ) {
    const { context } = request
    if (request.signal.aborted || !checkScope(context.scope, capability.id, targetIds).ok)
      return false
    const result = host.authority.current({ ...request, capability, targetIds, args })
    return (
      result.ok &&
      result.value.version === context.authorizationVersion &&
      result.value.callerId === context.callerId &&
      result.value.expiresAt > host.authority.now() &&
      checkScope(result.value.scope, capability.id, targetIds).ok
    )
  }
  const read = registry.register({
    ...searchCapabilities.read,
    parameters: obj({}),
    resolve: () => success(readTargets),
    async execute(args, request) {
      const profile = await service.preferences()
      if (!valid(request, searchCapabilities.read, readTargets, args)) return refuse('denied')
      return success({
        saved: toPublic(pick(profile.settings)),
        filters: SEARCH_FILTERS.map(f => f.value),
        sorts: SEARCH_SORT_OPTIONS.map(s => s.value),
        migrationPending: profile.migrationPending,
        activeWindow: 'unknown',
        rememberedFilterOverridesDefault: profile.settings.rememberLastFilter,
      })
    },
  })
  const query = registry.register({
    ...searchCapabilities.query,
    parameters: querySchema,
    resolve: () => success(local),
    async execute(args, request) {
      close()
      const run = generation
      try {
        const result = await fetchLocal(service, host.visible, request.context, args)
        if (!result.ok) return result
        if (run !== generation || request.signal.aborted) return refuse('cancelled')
        if (!valid(request, searchCapabilities.query, local, args)) return refuse('denied')
        const page = result.value
        session = { owner: owner(request.context), page, args, signal: request.signal }
        request.signal.addEventListener('abort', close, { once: true })
        timer = setTimeout(close, 120000)
        host.show(structuredClone(page.view))
        return success({
          display: 'local-only',
          count: page.view.rows.length,
          more: page.view.more,
          nextOffset: page.view.more ? page.view.offset + (page.query.limit ?? 0) : null,
          launch: 'manual-selection-required',
        })
      } catch {
        if (run === generation) close()
        return refuse('unavailable')
      }
    },
  })
  const plan = registry.register({
    ...searchCapabilities.plan,
    parameters: preferenceSchema,
    resolve: args => {
      const targets = settingIds(toInternal(args))
      return targets.length ? success(targets) : refuse('invalid')
    },
    async execute(args, request) {
      const { settings, migrationPending } = await service.preferences()
      const internal = toInternal(args)
      if (!valid(request, searchCapabilities.plan, settingIds(internal), args))
        return refuse('denied')
      const changed = keys(internal).filter(key => settings[key] !== internal[key])
      if (migrationPending && changed.some(k => k === 'maxResultsPerPage' || k === 'sortBy'))
        return refuse('unavailable')
      return success({
        changes: changed.length
          ? [publicDiff(pick(settings, changed), pick({ ...settings, ...internal }, changed))]
          : [],
        rememberedFilterOverridesDefault: args.rememberLastFilter ?? settings.rememberLastFilter,
      })
    },
  })

  function choose(pageId: string, rowId: string, context: OperationContext) {
    if (
      !session ||
      session.page.view.pageId !== pageId ||
      owner(context) !== session.owner ||
      session.signal.aborted ||
      Date.now() >= session.page.view.expiresAt
    )
      return refuse('expired')
    if (context.mode === 'suggest' || inFlight) return refuse('denied')
    return select(session, rowId)
  }
  function candidate(d: ActionDiff, context: OperationContext) {
    return session &&
      session.owner === owner(context) &&
      Date.now() < session.page.view.expiresAt &&
      !session.signal.aborted &&
      session.choice &&
      same(session.choice.diff, d)
      ? session
      : null
  }
  const resolve: PlanHost['resolve'] = async (row, d, direction, request) => {
    if (d.kind !== 'action' || d.capabilityVersion !== 1) return refuse('invalid')
    if (d.capabilityId === 'search.open') {
      if (
        direction === 'undo' ||
        row.plan.selectedDiffIds.length !== 1 ||
        !candidate(d, request.context)
      )
        return refuse('conflict')
      return success({ capability: searchCapabilities.open, targetIds: d.targetIds })
    }
    if (d.capabilityId !== 'search.save') return refuse('unavailable')
    const parsed = parseDiff(d)
    if (!parsed) return refuse('invalid')
    if (direction !== 'inspect') {
      const expected = direction === 'undo' ? parsed.after : parsed.before
      const { settings } = await service.preferences()
      if (keys(expected).some(k => expected[k] !== settings[k])) return refuse('conflict')
    }
    return success({ capability: searchCapabilities.save, targetIds: d.targetIds })
  }

  function approved(d: ActionDiff, r: ExecutionRequest) {
    const c = r.confirmation
    const args = (r as AuthorizationCheck).args as {
      diff?: ActionDiff
      planId?: string
      revision?: number
    }
    const capability =
      d.capabilityId === 'search.open' ? searchCapabilities.open : searchCapabilities.save
    return (
      r.context.mode !== 'suggest' &&
      c &&
      c.planId === args?.planId &&
      c.revision === args.revision &&
      c.risk === capability.risk &&
      c.diffIds.length === 1 &&
      c.diffIds[0] === d.id &&
      same(c.targetIds, d.targetIds) &&
      same(args.diff, d) &&
      valid(r, capability, d.targetIds, args)
    )
  }
  async function save(
    d: ActionDiff,
    r: ExecutionRequest,
    undo: boolean,
    beforeWrite?: () => Promise<void>
  ): Promise<Result<ActionEffect>> {
    const parsed = parseDiff(d)
    if (!parsed || d.capabilityId !== 'search.save') return refuse('invalid')
    const [before, after] = undo ? [parsed.after, parsed.before] : [parsed.before, parsed.after]
    const fields = keys(after)
    let committed = false
    try {
      const profile = await service.preferences()
      if (profile.migrationPending && fields.some(k => k === 'maxResultsPerPage' || k === 'sortBy'))
        return refuse('unavailable')
      if (fields.some(k => profile.settings[k] !== before[k])) return refuse('conflict')
      await beforeWrite?.()
      if (!approved(d, r)) return refuse('denied')
      await service.commit(
        fields.map(key => ({ key, expected: profile.expected(key), value: after[key]! }))
      )
      committed = true
      const { settings } = await service.preferences()
      if (fields.some(k => settings[k] !== after[k])) return manual(d)
      return success({
        diffId: d.id,
        state: undo ? 'restored' : 'applied',
        ...(!undo && { compensationRef: receiptPrefix + d.id }),
      })
    } catch (error) {
      return committed ? manual(d) : refuse(error === 'conflict' ? 'conflict' : 'failed')
    }
  }
  async function open(
    d: ActionDiff,
    r: ExecutionRequest,
    beforeWrite?: () => Promise<void>
  ): Promise<Result<ActionEffect>> {
    const selected = candidate(d, r.context)
    if (inFlight || !selected?.choice || !approved(d, r)) return refuse('denied')
    inFlight = selected
    const position = selected.choice.position
    selected.choice = undefined // claim synchronously, including failed or denied attempts
    const current = () =>
      session === selected &&
      !selected.signal.aborted &&
      Date.now() < selected.page.view.expiresAt &&
      approved(d, r) &&
      valid(r, searchCapabilities.query, local, selected.args)
    try {
      if (!current()) return refuse('denied')
      const fresh = await fetchLocal(service, host.visible, r.context, selected.args, true)
      if (!fresh.ok) return fresh
      const { query, indices, challenge, fingerprint } = fresh.value
      if (!challenge || fingerprint !== selected.page.fingerprint) return refuse('conflict')
      if (!current()) return refuse('denied')
      const vote = await service.open(query, indices[position], challenge)
      if (!vote) return refuse('denied')
      cancelVote = () => {
        void service.cancel(query, indices[position], vote).catch(() => {})
      }
      if (!current()) return refuse('denied')
      r.signal.addEventListener('abort', cancelVote, { once: true })
      // Recheck the local visibility policy after the native dialog as well as
      // permission expiry/revocation. Native code independently compares identity.
      const checked = await fetchLocal(service, host.visible, r.context, selected.args)
      if (!checked.ok || checked.value.fingerprint !== fingerprint) return refuse('conflict')
      await beforeWrite?.()
      if (!current()) return refuse('denied')
      const result = await service.open(query, indices[position], vote)
      r.signal.removeEventListener('abort', cancelVote)
      cancelVote = undefined
      if (result !== null) return manual(d)
      return success({ diffId: d.id, state: 'applied' })
    } catch (error) {
      return refuse(
        error === 'denied' || error === 'expired' || error === 'conflict' ? error : 'failed'
      )
    } finally {
      if (cancelVote) {
        r.signal.removeEventListener('abort', cancelVote)
        cancelVote()
        cancelVote = undefined
      }
      inFlight = undefined
      if (session === selected) close()
    }
  }
  const actions: ActionExecutor = {
    apply: (d, r, guard) =>
      d.capabilityId === 'search.open' ? open(d, r, guard) : save(d, r, false, guard),
    async compensate(ref, r, guard) {
      const d = ((r as AuthorizationCheck).args as { diff?: ActionDiff })?.diff
      if (!d || ref !== receiptPrefix + d.id) return refuse('invalid')
      return save(d, r, true, guard)
    },
  }
  return {
    choose,
    close,
    actions,
    resolve,
    dispose() {
      close()
      query()
      plan()
      read()
    },
  }
}
