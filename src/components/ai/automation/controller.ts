import { initialIds, inventory, scope } from './inventory'
import { approved, type Confirm } from './approval'
import { equal } from '../plans/layout'
import {
  active,
  empty,
  grant,
  tick,
  type Entry,
  type Options,
  type State,
  type Trigger,
  valid,
} from './schedule'
import { plan, snapshot } from './planner'
import { clearPlans, execute, status, undo } from './execution'

const key = ['desktopgo', 'ai', 'automation', 'v1'].join('.')
const stopKey = `${key}.stop`
const cancelKey = `${key}.cancel`
const refreshKey = `${key}.refresh`
export function read(): State {
  const raw = localStorage.getItem(key)
  if (!raw) return empty()
  const state = JSON.parse(raw) as State
  if (
    !Array.isArray(state.seen) ||
    !Array.isArray(state.history) ||
    !Number.isFinite(state.due) ||
    (state.grant && !valid(state.grant))
  )
    throw Error('invalid')
  if (state.grant && localStorage.getItem(stopKey) === state.grant.token) state.grant.paused = true
  return state
}
function publish(k: string, v: string) {
  localStorage.setItem(k, v)
  window.dispatchEvent(new CustomEvent(key, { detail: k }))
}
export function observe(listener: (k: 'state' | 'stop' | 'refresh') => void) {
  const notify = (k: string | null) => {
    if (k === null || k === stopKey || k === cancelKey) listener('stop')
    else if (k === key) listener('state')
    else if (k === refreshKey) listener('refresh')
  }
  const storage = (e: StorageEvent) => notify(e.key)
  const local = (e: Event) => notify((e as CustomEvent<string>).detail)
  window.addEventListener('storage', storage)
  window.addEventListener(key, local)
  return () => {
    window.removeEventListener('storage', storage)
    window.removeEventListener(key, local)
  }
}
const save = (s: State) => publish(key, JSON.stringify(s))
const exclusive = <T>(fn: () => Promise<T>) => navigator.locks.request(key, fn)
export const cancel = () => publish(cancelKey, crypto.randomUUID())
export function pause() {
  const g = read().grant
  if (g) publish(stopKey, g.token)
  cancel()
}
export function revoke() {
  pause()
  return exclusive(async () => save({ ...empty(), history: read().history }))
}
export function authorize(options: Options, signal: AbortSignal) {
  const epoch = localStorage.getItem(cancelKey)
  return exclusive(async () => {
    if (!valid(options)) throw Error('invalid')
    const live = () => localStorage.getItem(cancelKey) === epoch
    const watch = options.group || options.suggest
    if (!watch && !(await scope(options.groups, signal, live))) throw Error('protected')
    const ids = watch ? await initialIds(options.groups, signal, live) : []
    signal.throwIfAborted()
    if (localStorage.getItem(cancelKey) !== epoch) return
    const state = grant(read(), options, ids, Date.now())
    save(state)
  })
}
export function resume(signal: AbortSignal) {
  const epoch = localStorage.getItem(cancelKey)
  return exclusive(async () => {
    const state = read(),
      g = state.grant
    if (!g || !g.paused || !active({ ...g, paused: false }, Date.now())) throw Error('expired')
    // Never catch up additions that occurred while paused.
    const live = () =>
      epoch === localStorage.getItem(cancelKey) && Date.now() < g.expires && !signal.aborted
    if (!g.group && !g.suggest && !(await scope(g.groups, signal, live))) throw Error('protected')
    const ids = g.group || g.suggest ? await initialIds(g.groups, signal, live) : []
    if (!live()) return
    state.baseline = [...new Set([...(state.baseline ?? []), ...ids])]
    g.paused = false
    g.token = crypto.randomUUID()
    save(state)
  })
}
function reviewGate(state: State, signal: AbortSignal) {
  const epoch = localStorage.getItem(cancelKey)
  const until = Date.now() + 60_000
  const activeAtStart = active(state.grant, Date.now())
  return () =>
    !signal.aborted &&
    Date.now() < until &&
    localStorage.getItem(cancelKey) === epoch &&
    equal(read(), state) &&
    (!activeAtStart || active(state.grant, Date.now()))
}
export async function clear(
  state: State,
  signal: AbortSignal,
  confirm: () => boolean | Promise<boolean>
) {
  const live = reviewGate(state, signal)
  if (!(await approved(signal, live, confirm))) return
  return exclusive(async () => {
    if (!live() || !(await clearPlans()).ok) throw Error('conflict')
    save({ ...read(), history: [] })
  })
}
export async function dryRun(options: Options, signal: AbortSignal) {
  const g = grant(empty(), options, [], Date.now()).grant!
  const s = await snapshot(options.groups, signal)
  return { ...plan(s, { grant: g, added: [...s.apps.keys()], weekly: true }), names: s.names }
}
export function undoEntry(entry: Entry, signal: AbortSignal, confirm: Confirm) {
  return exclusive(async () => {
    const state = read(),
      found = state.history.find(
        e => e.ref?.planId === entry.ref?.planId && e.outcome === 'applied'
      )
    if (!found || !equal(found, entry)) throw Error('conflict')
    const result = await undo(found, signal, confirm, reviewGate(state, signal))
    if (result === 'cancelled') return
    if (result === 'undone' || result === 'manual') {
      found.outcome = result
      save(state)
      publish(refreshKey, crypto.randomUUID())
    }
    if (result !== 'undone') throw Error(result)
  })
}
export function current(token: string) {
  const g = read().grant
  return active(g, Date.now()) && g.token === token
}
async function run(trigger: Trigger, entry: Entry, fence: () => void, signal: AbortSignal) {
  // A1 checks cancellation at each batch boundary, including grants expiring mid-run.
  const ttl = Math.max(0, Math.min(120_000, trigger.grant.expires - Date.now()))
  signal = AbortSignal.any([signal, AbortSignal.timeout(ttl)])
  const s = await snapshot(trigger.grant.groups, signal, () => current(trigger.grant.token))
  if (!current(trigger.grant.token) || signal.aborted) return 'cancelled'
  const { report, change, blocked } = plan(s, trigger)
  Object.assign(entry, report)
  if (blocked) return 'protected'
  if (!change) return 'unchanged'
  return execute(
    change,
    trigger,
    signal,
    () => current(trigger.grant.token),
    ref => {
      entry.ref = ref
      fence()
    }
  )
}
export async function poll(signal: AbortSignal): Promise<Entry | undefined> {
  return navigator.locks.request(key, { ifAvailable: true }, async lock => {
    if (!lock || signal.aborted) return
    const entry = await tick(
      {
        now: Date.now,
        read,
        save,
        status,
        run,
        inventory: (g, known) => inventory(g.groups, known, signal, () => current(g.token)),
      },
      signal
    )
    if (entry?.outcome === 'applied') publish(refreshKey, crypto.randomUUID())
    return entry
  })
}
