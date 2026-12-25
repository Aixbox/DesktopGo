import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import { loadVisibleIcons } from '../../../lib/iconLibrary'
import {
  active,
  empty,
  grant,
  safeId,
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
    const [icons, layout] = await Promise.all([loadVisibleIcons(48), readLayoutStrict('scroll')])
    if (!options.groups.every(id => layout?.scrollGroups?.some(group => group.id === id)))
      throw Error('conflict')
    signal.throwIfAborted()
    if (localStorage.getItem(cancelKey) !== epoch) return
    const state = grant(
      read(),
      options,
      icons.map(i => i.id),
      Date.now()
    )
    save(state)
  })
}
export function resume() {
  const epoch = localStorage.getItem(cancelKey)
  return exclusive(async () => {
    const state = read(),
      g = state.grant
    if (!g || !g.paused || !active({ ...g, paused: false }, Date.now())) throw Error('expired')
    // Never catch up additions that occurred while paused.
    const icons = await loadVisibleIcons(48)
    if (epoch !== localStorage.getItem(cancelKey)) return
    state.seen = [...new Set([...state.seen, ...icons.map(i => i.id).filter(safeId)])]
    g.paused = false
    g.token = crypto.randomUUID()
    save(state)
  })
}
export function clear() {
  cancel()
  return exclusive(async () => {
    if (!(await clearPlans()).ok) throw Error('conflict')
    save({ ...read(), history: [] })
  })
}
export async function dryRun(options: Options, signal: AbortSignal) {
  const s = await snapshot(options.groups, signal)
  const g = grant(empty(), options, [], Date.now()).grant!
  return plan(s, { grant: g, added: [...s.apps.keys()], weekly: true })
}
export function undoEntry(
  entry: Entry,
  signal: AbortSignal,
  confirm: (details: string) => boolean
) {
  return exclusive(async () => {
    const state = read(),
      found = state.history.find(
        e => e.ref?.planId === entry.ref?.planId && e.outcome === 'applied'
      )
    if (!found) throw Error('conflict')
    const result = await undo(found, signal, confirm)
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
  const s = await snapshot(trigger.grant.groups, signal)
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
        async inventory() {
          const layout = await readLayoutStrict('scroll')
          return (
            layout?.scrollGroups?.flatMap(g =>
              g.itemIds.filter(id => !id.startsWith('folder:') && !id.startsWith('widget:'))
            ) ?? []
          )
        },
      },
      signal
    )
    if (entry?.outcome === 'applied') publish(refreshKey, crypto.randomUUID())
    return entry
  })
}
