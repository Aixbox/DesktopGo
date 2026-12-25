import { obj, str } from '@earendil-works/pi-schema'
import {
  checkScope,
  refuse,
  success,
  type Capability,
  type ClassificationPort,
  type ExecutionRequest,
  type OperationContext,
  type Result,
  type SearchConsent,
  type UsageEvent,
  type UsagePort,
} from '../contracts/index'
import {
  evaluate,
  identify,
  keywords,
  localMatch,
  productKey,
  proofReason,
  target,
  type Candidate,
  type Category,
  type Evidence,
  type Product,
  type Proof,
} from './evidence'
import { provider, type Reply, type WebSettings } from './settings'

export const operation = 'web.lookup'
export interface WebTaskInput {
  context: OperationContext
  purpose: 'classify' | 'organize' | 'layout' | 'settings'
  noWeb: boolean
  items: readonly Candidate[]
  categories: readonly Category[]
  sessionRef: string
  signal: AbortSignal
  /** Host checks grant expiry, live authorization, protected state and baseline on every boundary. */
  current: (snapshot: OperationContext) => boolean
  usage: Pick<UsagePort, 'record'>
  english?: boolean
}
type State = 'pending' | 'running' | 'sent' | 'cache' | 'skipped' | 'failed'
type Row = {
  id: string
  product: Product
  objectIds: string[]
  state: State
  result?: Result<readonly Evidence[]>
  job?: Promise<Result<readonly Evidence[]>>
}
const parameters = obj({ objectId: str() })
const identity = (c: OperationContext) =>
  JSON.stringify([
    c.taskId,
    c.sessionId,
    c.callerId,
    c.source,
    c.mode,
    c.baseline,
    c.authorizationVersion,
    c.layoutMode,
    c.containerId,
    c.selectedIds,
    c.scope,
  ])
/** One shared instance per task. UI holds approve/stop; tools receive only capability. */
export async function createWebTask(settings: WebSettings, input: WebTaskInput) {
  const context = structuredClone(input.context),
    en = !!input.english
  const { items, categories, noWeb, purpose } = structuredClone({
    items: input.items,
    categories: input.categories,
    noWeb: input.noWeb,
    purpose: input.purpose,
  })
  const config = settings.config()
  const info =
    noWeb || config.mode === 'off' || (purpose !== 'classify' && purpose !== 'organize')
      ? { ...config, available: false }
      : await settings.status()
  const { budget } = info
  const [user, builtins] = await Promise.all([settings.store.load(), settings.store.builtins()])
  const catalog = { user, builtins, categories }
  const local: Evidence[] = [],
    rows = new Map<string, Row>(),
    groups = new Map<string, Row>()
  const controller = new AbortController()
  const listeners = new Set<() => void>()
  const changed = () => listeners.forEach(fn => fn())
  const knownIds = new Set<string>()
  const tr = (zh: string, english: string) => (en ? english : zh)
  let approved = new Set<string>(),
    batch: string[] = [],
    denied = false
  const live = () =>
    !controller.signal.aborted &&
    !input.signal.aborted &&
    config.version === info.version &&
    settings.config().version === info.version &&
    input.current(structuredClone(context))
  const usageWrites = new Set<Promise<unknown>>()
  function record(
    id: string,
    disposition: 'sent' | 'cache' | 'skipped',
    status: UsageEvent['status'] = 'completed',
    startedAt = Date.now(),
    toolCallId: string | null = null
  ) {
    const event: UsageEvent = {
      kind: 'search',
      eventId: id,
      queryId: id,
      taskId: context.taskId,
      sessionRef: input.sessionRef,
      taskType: purpose,
      provider,
      disposition,
      status,
      startedAt,
      occurredAt: Date.now(),
      toolCallId,
    }
    const job = Promise.resolve()
      .then(() => input.usage.record(event))
      .catch(() => {})
    usageWrites.add(job)
    void job.finally(() => usageWrites.delete(job))
  }
  function card(
    ids: string[],
    product: string,
    origin: Evidence['origin'],
    reason: string,
    category?: Category
  ): Evidence {
    return {
      objectIds: [...ids],
      product,
      origin,
      reason,
      categoryId: category?.id ?? null,
      destinationId: category?.destinationId ?? null,
      sources: [],
      queriedAt: null,
      queryId: null,
    }
  }
  function proven(row: Row, proof: Proof, origin: 'cache' | 'web') {
    const category = target(categories, proof.purpose)
    const reason =
      proofReason(proof, en) + (category ? '' : tr(' · 请指定分类', ' · Choose a category'))
    return {
      ...card(row.objectIds, row.product.name, category ? origin : 'uncertain', reason, category),
      queryId: row.id,
      queriedAt: proof.queriedAt,
      sources: proof.sources,
    }
  }
  function skip(row: Row, reason: string) {
    if (row.state !== 'pending') return
    row.state = 'skipped'
    row.result = success([card(row.objectIds, row.product.name, 'uncertain', reason)])
    record(row.id, 'skipped')
  }
  if (live() && (purpose === 'classify' || purpose === 'organize'))
    for (const item of items) {
      const id = item.objectId
      if (
        !id ||
        knownIds.has(id) ||
        item.skip ||
        item.visibility === 'protected' ||
        item.visibility === 'private' ||
        !checkScope(context.scope, operation, [id]).ok ||
        (context.selectedIds.length && !context.selectedIds.includes(id))
      )
        continue
      knownIds.add(id)
      if (item.visibility !== 'public-app' && item.visibility !== 'unverified') continue
      const match = localMatch(item, catalog)
      if (match.known) {
        local.push(
          card(
            [id],
            item.name,
            match.target ? (match.user ? 'user' : 'local') : 'uncertain',
            match.user ? tr('用户指定', 'User choice') : tr('本地知识库', 'Local catalog'),
            match.target
          )
        )
        if (match.user)
          try {
            settings.invalidate(item.name)
          } catch {
            /* local rule still wins */
          }
        continue
      }
      const p = identify(item)
      if (!p || match.deleted) {
        local.push(
          card(
            [id],
            item.name,
            'uncertain',
            match.deleted
              ? tr('已删除的分类', 'Deleted classification')
              : tr('请确认公开产品名', 'Verify the public product name')
          )
        )
        if (match.deleted)
          try {
            settings.invalidate(item.name)
          } catch {
            /* ignore unavailable cache */
          }
        record(crypto.randomUUID(), 'skipped')
        continue
      }
      const key = productKey(p),
        row = groups.get(key) ?? {
          id: crypto.randomUUID(),
          product: p,
          objectIds: [] as string[],
          state: 'pending',
        }
      row.objectIds.push(id)
      groups.set(key, row)
      rows.set(row.id, row)
    }
  for (const row of rows.values()) {
    const proof = settings.read(row.product, Date.now())
    if (proof) {
      row.state = 'cache'
      row.result = success([proven(row, proof, 'cache')])
      record(row.id, 'cache')
    } else if (noWeb || info.mode === 'off' || !info.available)
      skip(
        row,
        noWeb || info.mode === 'off'
          ? tr('未授权联网', 'Search disabled')
          : tr('检索组件不可用', 'Search unavailable')
      )
  }
  const waiting = () =>
    [...rows.values()].filter(row => row.state === 'pending' && !batch.includes(row.id))
  function nextBatch() {
    if (!live() || denied || batch.some(id => ['pending', 'running'].includes(rows.get(id)!.state)))
      return false
    approved.clear()
    batch = waiting()
      .slice(0, budget.maxProducts)
      .map(r => r.id)
    changed()
    return !!batch.length
  }
  nextBatch()
  if (info.mode === 'public-auto') approved = new Set(batch)
  function consent(): SearchConsent {
    return {
      taskId: context.taskId,
      provider,
      authorizationVersion: context.authorizationVersion,
      policy:
        !live() || denied || noWeb
          ? 'denied'
          : approved.size && info.mode === 'ask'
            ? 'once'
            : info.mode,
      queries: batch.map(queryId => {
        const row = rows.get(queryId)!
        return { queryId, keywords: keywords(row.product), objectIds: [...row.objectIds] }
      }),
      allowedQueryIds: [...approved],
    }
  }
  function approve(ids: readonly string[]): Result<null> {
    if (
      !live() ||
      noWeb ||
      denied ||
      !info.available ||
      info.mode === 'off' ||
      !batch.length ||
      batch.some(id => rows.get(id)?.job || rows.get(id)?.state !== 'pending') ||
      ids.some(id => !batch.includes(id))
    )
      return refuse('denied')
    approved = new Set(ids)
    for (const id of batch) if (!approved.has(id)) skip(rows.get(id)!, tr('已跳过', 'Skipped'))
    if (!ids.length) {
      denied = true
      for (const row of waiting()) skip(row, tr('已跳过', 'Skipped'))
    }
    changed()
    return success(null)
  }
  const queue: (() => void)[] = []
  let active = 0
  function drain() {
    while (active < budget.concurrency && queue.length) queue.shift()!()
  }
  function stop() {
    if (controller.signal.aborted) return
    approved.clear()
    controller.abort()
    unsubscribe()
    input.signal.removeEventListener('abort', stop)
    for (const row of rows.values()) skip(row, tr('已停止', 'Stopped'))
    drain()
    changed()
  }
  const unsubscribe = settings.subscribe(stop)
  input.signal.addEventListener('abort', stop, { once: true })
  if (!live()) stop()
  async function execute(
    row: Row,
    request: ExecutionRequest
  ): Promise<Result<readonly Evidence[]>> {
    const valid = () =>
      live() &&
      !request.signal.aborted &&
      identity(request.context) === identity(context) &&
      approved.has(row.id)
    if (!valid()) {
      skip(row, tr('已停止', 'Stopped'))
      return refuse('cancelled')
    }
    const abort = new AbortController()
    const signal = AbortSignal.any([request.signal, controller.signal, abort.signal])
    const started = Date.now()
    row.state = 'running'
    changed()
    const timer = setTimeout(() => abort.abort(), budget.timeoutMs)
    let reply: Reply = { sent: false, error: 'unavailable', hits: [] }
    try {
      if (JSON.stringify(await settings.store.load()) !== JSON.stringify(user))
        return refuse('conflict')
      if (!valid() || signal.aborted) return refuse('cancelled')
      const pending = settings.runtime.search(row.product.name, budget, signal)
      // Native cancellation returns the actual dispatch bit. Bound even a broken adapter.
      let release: ReturnType<typeof setTimeout> | undefined
      const stopped = new Promise<Reply>(resolve => {
        const finish = () => {
          release = setTimeout(() => resolve({ sent: false, error: 'cancelled', hits: [] }), 250)
        }
        if (signal.aborted) finish()
        else signal.addEventListener('abort', finish, { once: true })
      })
      try {
        reply = await Promise.race([pending, stopped])
      } finally {
        clearTimeout(release)
      }
      if (!valid()) return refuse('cancelled')
      if (abort.signal.aborted || reply.error === 'timeout') return refuse('timeout')
      if (!reply.sent || reply.error)
        return refuse(reply.error === 'quota' ? 'budget' : (reply.error ?? 'unavailable'))
      const now = Date.now(),
        { proof, sources, conflict } = evaluate(
          row.product,
          reply.hits.slice(0, budget.numResults),
          now
        )
      if (JSON.stringify(await settings.store.load()) !== JSON.stringify(user))
        return refuse('conflict')
      if (!valid() || signal.aborted) return refuse('cancelled')
      row.state = 'sent'
      if (proof) {
        settings.write(row.product, proof)
        return success([proven(row, proof, 'web')])
      }
      const reason = conflict
        ? tr('同名或用途冲突', 'Conflicting purposes')
        : tr('缺少可信依据', 'Insufficient evidence')
      return success([
        {
          ...card(row.objectIds, row.product.name, 'uncertain', reason),
          sources,
          queryId: row.id,
          queriedAt: now,
        },
      ])
    } catch {
      return refuse('failed')
    } finally {
      clearTimeout(timer)
      if (row.state === 'running') row.state = valid() ? 'failed' : 'skipped'
      record(
        row.id,
        reply.sent ? 'sent' : 'skipped',
        row.state === 'skipped' ? 'cancelled' : row.state === 'failed' ? 'failed' : 'completed',
        started,
        request.callId
      )
    }
  }
  const lookup: ClassificationPort['lookup'] = async (id, request) => {
    const row = rows.get(id)
    if (
      !row ||
      !live() ||
      request.signal.aborted ||
      identity(request.context) !== identity(context) ||
      !checkScope(context.scope, operation, row.objectIds).ok
    )
      return refuse('denied')
    if (row.result) return structuredClone(row.result)
    if (!batch.includes(id)) return refuse('budget')
    if (!approved.has(id)) return refuse('confirmation-required')
    if (!row.job)
      row.job = new Promise(resolve => {
        queue.push(() => {
          active++
          void execute(row, request)
            .then(
              result => {
                row.result = result
                resolve(result)
              },
              () => resolve(refuse('failed'))
            )
            .finally(() => {
              active--
              changed()
              drain()
            })
        })
        queueMicrotask(drain)
      })
    const result = await row.job
    return live() && !request.signal.aborted ? structuredClone(result) : refuse('cancelled')
  }
  const find = (objectId: string) =>
    [...rows.values()].find(row => row.objectIds.includes(objectId))
  const capability: Capability<typeof parameters, unknown> = {
    id: operation,
    version: 1,
    risk: 'L0',
    previewable: true,
    recoverable: false,
    dependencies: [],
    objectTypes: ['application'],
    aliases: ['软件用途', '分类查证', 'software purpose'],
    description:
      'Look up a selected application by ID only. Separate local search permission required.',
    parameters,
    resolve({ objectId }, ctx) {
      if (!live() || identity(ctx) !== identity(context) || !knownIds.has(objectId))
        return refuse('denied')
      return success(find(objectId)?.objectIds ?? [objectId])
    },
    async execute({ objectId }, request) {
      const row = find(objectId)
      const result = row
        ? await lookup(row.id, request)
        : success(local.filter(e => e.objectIds.includes(objectId)))
      // Raw sources stay in the local evidence view, never in the model prompt.
      return result.ok
        ? success(
            result.value.map(({ objectIds, categoryId, destinationId, origin }) => ({
              objectIds,
              categoryId,
              destinationId,
              origin,
            }))
          )
        : refuse(result.reason)
    },
  }
  function evidence() {
    const cards = [...local]
    for (const row of rows.values()) {
      if (row.result?.ok) cards.push(...row.result.value)
      else if (row.result || !batch.includes(row.id))
        cards.push(
          card(
            row.objectIds,
            row.product.name,
            'uncertain',
            row.result
              ? tr('检索未完成', 'Search incomplete')
              : tr('超出本批预算', 'Batch limit reached')
          )
        )
    }
    return structuredClone(cards)
  }
  function progress() {
    return [...rows.values()].map(row => ({
      queryId: row.id,
      state: row.state,
      reason: row.result && !row.result.ok ? row.result.reason : null,
    }))
  }
  async function run(request: ExecutionRequest) {
    return Promise.all([...approved].map(id => lookup(id, request)))
  }
  return {
    capability,
    lookup,
    consent,
    approve,
    stop,
    nextBatch,
    progress,
    evidence,
    run,
    live,
    remaining: () => waiting().map(r => r.product.name),
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    flushUsage: () => Promise.all([...usageWrites]),
    user: structuredClone(user),
  }
}
export type WebTask = Awaited<ReturnType<typeof createWebTask>>
