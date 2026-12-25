import type { PlanRef } from '../contracts'

export const day = 86_400_000
export const defaults = {
  group: false,
  suggest: false,
  remind: false,
  sort: false,
  model: false,
  web: false,
  groups: [] as string[],
  days: 30,
}
export type Options = typeof defaults
export type Grant = Options & { token: string; issued: number; expires: number; paused: boolean }
export type Outcome =
  | 'started'
  | 'applied'
  | 'undone'
  | 'unchanged'
  | 'conflict'
  | 'cancelled'
  | 'failed'
  | 'manual'
  | 'protected'
export type Report = {
  moves: { id: string; from: string; to: string; suggested: boolean }[]
  sorted: string[]
  orders: { id: string; before: string[]; after: string[] }[]
  invalid: string[]
  unknown: string[]
}
export type Entry = Report & {
  at: number
  outcome: Outcome
  weekly: boolean
  newCount: number
  token: string
  issued: number
  expires: number
  scope: string[]
  ref?: PlanRef
}
export type State = {
  seen: string[]
  baseline?: string[]
  due: number
  history: Entry[]
  grant?: Grant
}
export const empty = (): State => ({ seen: [], due: 0, history: [] })
export const blank = (): Report => ({ moves: [], sorted: [], orders: [], invalid: [], unknown: [] })
export const safeId = (id: string) => typeof id === 'string' && /^[\w:-]{1,256}$/.test(id)
export function valid(o: Options) {
  return (
    o &&
    [o.group, o.suggest, o.remind, o.sort, o.model, o.web].every(x => typeof x === 'boolean') &&
    (o.group || o.suggest || o.remind || o.sort) &&
    ((!o.web && !o.model) || o.suggest) &&
    Number.isInteger(o.days) &&
    o.days >= (o.remind || o.sort ? 8 : 1) &&
    o.days <= 90 &&
    Array.isArray(o.groups) &&
    o.groups.length > 0 &&
    o.groups.every(safeId) &&
    new Set(o.groups).size === o.groups.length
  )
}
export function active(g: Grant | undefined, now: number): g is Grant {
  return (
    !!g &&
    valid(g) &&
    safeId(g.token) &&
    g.paused === false &&
    Number.isSafeInteger(g.issued) &&
    now >= g.issued &&
    now < g.expires &&
    g.expires === g.issued + g.days * day
  )
}
export function grant(state: State, options: Options, ids: string[], now: number): State {
  if (!valid(options)) throw Error('invalid')
  return {
    history: state.history,
    due: now + 7 * day,
    seen: [],
    baseline: ids.filter(safeId),
    grant: {
      ...structuredClone(options),
      token: crypto.randomUUID(),
      issued: now,
      expires: now + options.days * day,
      paused: false,
    },
  }
}
export type Trigger = { grant: Grant; added: string[]; weekly: boolean }
export interface SchedulerPorts {
  now(): number
  read(): State
  save(state: State): void
  inventory(g: Grant, known: Set<string>): Promise<{ added: string[]; baseline: string[] }>
  run(trigger: Trigger, entry: Entry, save: () => void, signal: AbortSignal): Promise<Outcome>
  status(ref: PlanRef): Promise<Outcome>
}
/** Run under the cross-window automation lock. Fence the trigger BEFORE planning:
 * a layout event, crash, late promise or undo can never submit the same addition twice. */
export async function tick(p: SchedulerPorts, signal: AbortSignal) {
  const state = p.read(),
    g = state.grant
  const pending = state.history.filter(e => e.outcome === 'started' || e.outcome === 'manual')
  for (const entry of pending) {
    const previous = entry.outcome
    entry.outcome = entry.ref ? await p.status(entry.ref) : 'cancelled'
    if (entry.outcome === 'conflict' || entry.outcome === 'failed') {
      if (g && g.token === entry.token) g.paused = true
    }
    if (previous !== entry.outcome) p.save(state)
    if (entry.outcome === 'manual') return
  }
  if (!active(g, p.now()) || signal.aborted) return
  const weekly = (g.sort || g.remind) && p.now() >= state.due
  const watch = g.group || g.suggest
  if (!weekly && !watch) return
  const seen = new Set([...state.seen, ...(state.baseline ?? [])])
  let added: string[] = []
  if (watch) {
    let delta
    try {
      delta = await p.inventory(g, seen)
    } catch (error) {
      if (signal.aborted || !active(g, p.now())) return
      throw error
    }
    if (signal.aborted || !active(g, p.now())) return
    added = [...new Set(delta.added)].filter(id => safeId(id) && !seen.has(id))
    if (delta.baseline.length) {
      state.baseline = [...new Set([...(state.baseline ?? []), ...delta.baseline])]
      if (!weekly && !added.length) p.save(state)
    }
  }
  if ((!weekly && !added.length) || signal.aborted || !active(g, p.now())) return
  state.seen.push(...added)
  if (weekly) state.due = p.now() + 7 * day
  const entry: Entry = {
    ...blank(),
    token: g.token,
    issued: g.issued,
    scope: [...g.groups],
    expires: g.expires,
    at: p.now(),
    outcome: 'started',
    newCount: added.length,
    weekly,
  }
  state.history.unshift(entry)
  state.history.length = Math.min(state.history.length, 100)
  const save = () => p.save(state)
  save()
  try {
    entry.outcome = await p.run({ grant: g, added, weekly }, entry, save, signal)
  } catch {
    entry.outcome = entry.ref ? 'manual' : signal.aborted ? 'cancelled' : 'failed'
  }
  if (entry.outcome === 'conflict' || entry.outcome === 'failed') g.paused = true
  save()
  return entry
}
