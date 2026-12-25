import { invoke } from '@tauri-apps/api/core'
import type { ManualReview } from './verification'
import {
  loadAiIconCategoryState,
  loadBuiltinIconCategories,
  saveAiIconCategoryState,
  type AiIconCategoryState,
} from '../../../lib/aiIconCategories'
import type { UsagePort, UsageEvent, Result } from '../contracts'
import { lower, productKey, validProof, type Hit, type Product, type Proof } from './evidence'

export const provider = 'Exa (api.exa.ai)'
export const defaults = {
  maxProducts: 10,
  requestsPerProduct: 1,
  numResults: 3,
  concurrency: 2,
  timeoutMs: 8000,
  ttlMs: 7 * 86400000,
}
export type Budget = typeof defaults
export type Policy = 'off' | 'ask' | 'public-auto'
export type RuntimeStatus = { verified: boolean; keyConfigured: boolean }
export type Reply = {
  sent: boolean | null
  error: 'unavailable' | 'denied' | 'timeout' | 'cancelled' | 'quota' | 'failed' | null
  hits: Hit[]
}
export interface Runtime {
  status(): Promise<RuntimeStatus>
  search(
    product: string,
    budget: Budget,
    signal: AbortSignal,
    review?: ManualReview
  ): Promise<Reply>
}
const unavailable = { verified: false, keyConfigured: false }
export const nativeRuntime: Runtime = {
  status: () => invoke<RuntimeStatus>('ai_web_status').catch(() => unavailable),
  async search(product, budget, signal, review) {
    if (signal.aborted) return { sent: false, error: 'cancelled', hits: [] }
    const id = crypto.randomUUID()
    const cancel = () => void invoke('ai_web_cancel', { id }).catch(() => {})
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await invoke<Reply>('ai_web_search', {
        id,
        product: { name: product, review: review ?? null },
        count: budget.numResults,
        timeoutMs: budget.timeoutMs,
      })
    } catch {
      return { sent: null, error: 'unavailable', hits: [] }
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  },
}
export const categoryStore = {
  load: loadAiIconCategoryState,
  builtins: loadBuiltinIconCategories,
  save: saveAiIconCategoryState,
}
export type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const preference = 'desktopgo.web.v1.policy',
  cache = 'desktopgo.web.v1.cache:'
export function validateBudget(budget: Budget) {
  const range = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max
  if (
    !range(budget.maxProducts, 1, 100) ||
    budget.requestsPerProduct !== 1 ||
    !range(budget.numResults, 1, 10) ||
    !range(budget.timeoutMs, 100, 30000) ||
    !range(budget.concurrency, 1, 2) ||
    !range(budget.ttlMs, 0, 30 * 86400000)
  )
    throw Error('invalid')
  return { ...budget }
}
export function createWebSettings(
  storage: StoragePort = localStorage,
  runtime: Runtime = nativeRuntime,
  store = categoryStore
) {
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(fn => fn())
  function config(): { mode: Policy; budget: Budget; version: string } {
    try {
      const { mode, budget, version } = JSON.parse(storage.getItem(preference) ?? '{}')
      if (
        (mode === 'ask' || mode === 'public-auto' || mode === 'off') &&
        typeof version === 'string' &&
        version
      )
        return { mode, budget: validateBudget(budget), version }
    } catch {
      /* Invalid settings never imply permission. */
    }
    return { mode: 'off', budget: { ...defaults }, version: '' }
  }
  function configure(mode: Policy, budget: Budget, expectedVersion: string) {
    if (config().version !== expectedVersion) throw Error('conflict')
    if (!['off', 'ask', 'public-auto'].includes(mode)) throw Error('invalid')
    storage.setItem(
      preference,
      JSON.stringify({ mode, budget: validateBudget(budget), version: crypto.randomUUID() })
    )
    notify()
  }
  function proofs(): Record<string, Proof> {
    try {
      const value = JSON.parse(storage.getItem(cache) ?? '{}')
      if (value && typeof value === 'object' && !Array.isArray(value)) return value
    } catch {
      /* discard invalid cache */
    }
    return {}
  }
  function invalidate(name: string) {
    const items = proofs()
    for (const k of Object.keys(items)) {
      try {
        if (lower(JSON.parse(k)[0]) === lower(name)) delete items[k]
      } catch {
        delete items[k]
      }
    }
    storage.setItem(cache, JSON.stringify(items))
  }
  function read(p: Product, now: number) {
    const proof = proofs()[productKey(p)]
    if (!proof) return
    if (validProof(p, proof, now, config().budget.ttlMs)) return proof
    try {
      invalidate(p.name)
    } catch {
      /* unavailable */
    }
  }
  function write(p: Product, proof: Proof) {
    if (!config().budget.ttlMs) return
    try {
      storage.setItem(cache, JSON.stringify({ ...proofs(), [productKey(p)]: proof }))
    } catch {
      /* optional cache */
    }
  }
  const onChange = (e: StorageEvent) => {
    if (!e.key || e.key === preference || (e.key === cache && !e.newValue)) notify()
  }
  function subscribe(fn: () => void) {
    if (!listeners.size) globalThis.addEventListener?.('storage', onChange)
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
      if (!listeners.size) globalThis.removeEventListener?.('storage', onChange)
    }
  }
  async function status() {
    const { verified, keyConfigured } = await runtime.status().catch(() => unavailable)
    return {
      ...config(),
      provider,
      verified,
      keyConfigured,
      available: verified === true && keyConfigured === true,
    }
  }
  // UI-only explicit remember/delete. Existing category storage is name-based, not vendor-based.
  async function remember(
    name: string,
    category: string | null,
    expected: AiIconCategoryState,
    beforeWrite?: () => Promise<void>
  ): Promise<Result<AiIconCategoryState>> {
    const edit = async (): Promise<Result<AiIconCategoryState>> => {
      if (!name.trim() || (category !== null && !category.trim()))
        return { ok: false, reason: 'invalid' }
      const [user, builtins] = await Promise.all([store.load(), store.builtins()])
      if (JSON.stringify(expected) !== JSON.stringify(user))
        return { ok: false, reason: 'conflict' }
      const same = (n: string) => lower(n) === lower(name)
      const entries = user.entries.filter(e => !same(e.name))
      const deletedBuiltinNames = user.deletedBuiltinNames.filter(n => !same(n))
      if (category) entries.push({ name, category })
      else {
        const builtin = builtins.find(b => same(b.name))
        if (builtin) deletedBuiltinNames.push(builtin.name)
      }
      if (beforeWrite) await beforeWrite()
      await store.save({ entries, deletedBuiltinNames }, user.revision, beforeWrite)
      invalidate(name)
      notify()
      const value = await store.load()
      if (
        (user.revision !== undefined && value.revision !== user.revision + 1) ||
        JSON.stringify(value.entries) !== JSON.stringify(entries) ||
        JSON.stringify(value.deletedBuiltinNames) !== JSON.stringify(deletedBuiltinNames)
      )
        return { ok: false, reason: 'conflict' }
      return { ok: true, value }
    }
    try {
      return await (globalThis.navigator?.locks
        ? navigator.locks.request('desktopgo.web.categories', edit)
        : edit())
    } catch (error) {
      return {
        ok: false,
        reason: error instanceof Error && error.message === 'conflict' ? 'conflict' : 'failed',
      }
    }
  }
  async function testConnection(
    approval: { version: string; keywords: 'DBeaver 软件用途' },
    signal: AbortSignal,
    usage: UsagePort
  ) {
    const info = await status()
    if (
      signal.aborted ||
      !info.available ||
      info.mode === 'off' ||
      info.version !== approval.version ||
      approval.keywords !== 'DBeaver 软件用途'
    )
      return false
    const controller = new AbortController()
    const unsubscribe = subscribe(() => controller.abort())
    const id = crypto.randomUUID(),
      startedAt = Date.now()
    try {
      const result = await runtime.search(
        'DBeaver',
        info.budget,
        AbortSignal.any([signal, controller.signal])
      )
      const cancelled =
        controller.signal.aborted || signal.aborted || config().version !== info.version
      if (result.sent === null) return false
      const event: UsageEvent = {
        kind: 'search',
        eventId: id,
        queryId: id,
        taskId: id,
        sessionRef: id,
        taskType: 'connection-test',
        toolCallId: null,
        provider,
        startedAt,
        occurredAt: Date.now(),
        status: cancelled ? 'cancelled' : result.error ? 'failed' : 'completed',
        disposition: result.sent ? 'sent' : 'skipped',
      }
      await usage.record(event).catch(() => {})
      return result.sent && !result.error && !cancelled
    } finally {
      unsubscribe()
    }
  }
  return {
    runtime,
    store,
    status,
    config,
    configure,
    clearCache() {
      storage.removeItem(cache)
      notify()
    },
    invalidate,
    read,
    write,
    remember,
    subscribe,
    testConnection,
  }
}
export type WebSettings = ReturnType<typeof createWebSettings>
