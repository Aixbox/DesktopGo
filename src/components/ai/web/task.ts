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
import {
  reviewable,
  verifiedProduct,
  reviewLifetime,
  type PublicIdentity,
  type ManualReview,
} from './verification'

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
  review?: ManualReview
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
  const reviews = new Map<string, Candidate>()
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
  const receipts = new Set<Promise<void>>()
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
              : tr('公开身份未核实', 'Public identity unverified')
          )
        )
        if (match.deleted)
          try {
            settings.invalidate(item.name)
          } catch {
            /* ignore unavailable cache */
          }
        if (
          !p &&
          !match.deleted &&
          !noWeb &&
          info.mode !== 'off' &&
          info.available &&
          reviewable(item)
        )
          reviews.set(id, item)
        else record(crypto.randomUUID(), 'skipped')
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
  const reviewList = () =>
    !live() || denied ? [] : [...reviews.values()].map(({ objectId, name }) => ({ objectId, name }))
  function verify(objectId: string, identity: PublicIdentity): Result<null> {
    const item = reviews.get(objectId)
    if (
      !item ||
      !live() ||
      denied ||
      !reviewable(item) ||
      !checkScope(context.scope, operation, [objectId]).ok
    )
      return refuse('denied')
    const product = verifiedProduct(identity)
    if (!product) return refuse('invalid')
    const match = localMatch({ ...item, name: product.name }, catalog)
    if (match.deleted) return refuse('denied')
    const key = productKey(product)
    const existing = groups.get(key)
    if (
      [...groups.values()].some(
        row =>
          row.product.manual &&
          row.product.name.toLowerCase() === product.name.toLowerCase() &&
          row.product.vendor.toLowerCase() === product.vendor.toLowerCase() &&
          row.product.hosts[0] !== product.hosts[0]
      )
    )
      return refuse('conflict')
    if (
      existing &&
      (existing.job || approved.has(existing.id) || !['pending', 'cache'].includes(existing.state))
    )
      return refuse('conflict')
    if (existing?.review && existing.review.expiresAt <= Date.now()) return refuse('expired')
    reviews.delete(objectId)
    const index = local.findIndex(c => c.objectIds.includes(objectId))
    if (index !== -1) local.splice(index, 1)
    if (match.known) {
      local.push(
        card(
          [objectId],
          product.name,
          match.target ? (match.user ? 'user' : 'local') : 'uncertain',
          match.user ? tr('用户指定', 'User choice') : tr('本地知识库', 'Local catalog'),
          match.target
        )
      )
    } else if (existing) {
      existing.objectIds.push(objectId)
      if (existing.result?.ok) {
        existing.result = success(
          existing.result.value.map(c => ({ ...c, objectIds: [...existing.objectIds] }))
        )
      } else {
        // A changed confirmation scope gets a fresh opaque ID, invalidating stale UI approvals.
        const old = existing.id
        rows.delete(old)
        existing.id = crypto.randomUUID()
        rows.set(existing.id, existing)
        batch = batch.map(id => (id === old ? existing.id : id))
      }
    } else {
      const review = {
        name: product.name,
        vendor: product.vendor,
        host: product.hosts[0],
        expiresAt: Date.now() + reviewLifetime,
      }
      const row: Row = {
        id: crypto.randomUUID(),
        objectIds: [objectId],
        product,
        state: 'pending',
        review,
      }
      groups.set(key, row)
      rows.set(row.id, row)
      const proof = settings.read(product, Date.now())
      if (proof) {
        row.state = 'cache'
        row.result = success([proven(row, proof, 'cache')])
        record(row.id, 'cache')
      } else if (
        batch.length < budget.maxProducts &&
        batch.every(
          id => rows.get(id)?.review && rows.get(id)?.state === 'pending' && !approved.has(id)
        )
      )
        batch.push(row.id)
      else if (!batch.some(id => ['pending', 'running'].includes(rows.get(id)!.state))) nextBatch()
    }
    changed()
    return success(null)
  }
  function consent(): SearchConsent {
    return {
      taskId: context.taskId,
      provider,
      authorizationVersion: context.authorizationVersion,
      policy:
        !live() || denied || noWeb
          ? 'denied'
          : info.mode === 'ask' || batch.some(id => rows.get(id)?.review)
            ? approved.size
              ? 'once'
              : 'ask'
            : info.mode,
      queries: batch.map(queryId => {
        const row = rows.get(queryId)!
        return { queryId, keywords: keywords(row.product), objectIds: [...row.objectIds] }
      }),
      allowedQueryIds: [...approved],
    }
  }
  function skipReview(id: string) {
    if (!reviews.delete(id)) return
    record(crypto.randomUUID(), 'skipped')
    changed()
  }
  function discardReviews() {
    for (const id of reviews.keys()) skipReview(id)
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
    if (ids.some(id => (rows.get(id)?.review?.expiresAt ?? Infinity) <= Date.now()))
      return refuse('expired')
    approved = new Set(ids)
    for (const id of batch) if (!approved.has(id)) skip(rows.get(id)!, tr('已跳过', 'Skipped'))
    if (!ids.length) {
      denied = true
      discardReviews()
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
    discardReviews()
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
    // Native manual confirmation has its own deadline. Rust starts the HTTP budget only after approval.
    const consentWait = row.review ? Math.max(0, row.review.expiresAt - Date.now()) : 0
    const timer = setTimeout(() => abort.abort(), budget.timeoutMs + consentWait)
    let reply: Reply = { sent: false, error: 'unavailable', hits: [] }
    let awaitingReceipt = false
    try {
      if (JSON.stringify(await settings.store.load()) !== JSON.stringify(user))
        return refuse('conflict')
      if (!valid() || signal.aborted) return refuse('cancelled')
      if (row.review && row.review.expiresAt <= Date.now()) return refuse('expired')
      // An abort ends the evidence path immediately, not the native dispatch accounting.
      // A lost IPC response is unknown, never proof of a skipped request.
      awaitingReceipt = true
      const pending = settings.runtime.search(row.product.name, budget, signal, row.review)
      let finish!: () => void
      const stopped = new Promise<null>(resolve => {
        finish = () => resolve(null)
        if (signal.aborted) finish()
        else signal.addEventListener('abort', finish, { once: true })
      })
      const result = await Promise.race([pending, stopped]).finally(() =>
        signal.removeEventListener('abort', finish)
      )
      if (!result) {
        const timedOut = abort.signal.aborted && valid()
        const receipt = pending
          .then(({ sent }) => {
            if (typeof sent === 'boolean')
              record(
                row.id,
                sent ? 'sent' : 'skipped',
                timedOut ? 'failed' : 'cancelled',
                started,
                request.callId
              )
          })
          .catch(() => {})
        receipts.add(receipt)
        void receipt.finally(() => receipts.delete(receipt))
        return refuse(timedOut ? 'timeout' : 'cancelled')
      }
      reply = result
      awaitingReceipt = typeof reply.sent !== 'boolean'
      if (!valid()) return refuse('cancelled')
      if (abort.signal.aborted || reply.error === 'timeout') return refuse('timeout')
      if (!reply.sent && reply.error === 'denied') {
        row.state = 'skipped'
        return refuse('denied')
      }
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
      if (!awaitingReceipt)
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
    reviewList,
    skipReview,
    verify,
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
    async flushUsage() {
      await Promise.all([...rows.values()].map(row => row.job))
      await Promise.all([...receipts])
      await Promise.all([...usageWrites])
    },
    user: structuredClone(user),
  }
}
export type WebTask = Awaited<ReturnType<typeof createWebTask>>
