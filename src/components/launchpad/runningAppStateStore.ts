import type { RunningAppEntry, RunningAppState } from './runningAppStatusService'

type Listener = () => void
type States = Readonly<Record<string, RunningAppState>>

/** One store per icon area. Subscribers only observe their own icon ID. */
export function createRunningAppStateStore() {
  let apps = new Map<string, RunningAppEntry>()
  const states = new Map<string, RunningAppState>()
  const listeners = new Map<string, Set<Listener>>()
  let emptyPending = false

  function publish(changes: Map<string, RunningAppState | undefined>) {
    for (const [id, state] of changes) {
      if (state === undefined) states.delete(id)
      else states.set(id, state)
    }
    for (const id of changes.keys()) listeners.get(id)?.forEach(listener => listener())
  }

  return {
    get: (id: string) => states.get(id),
    subscribe(id: string, listener: Listener) {
      const subscribers = listeners.get(id) ?? new Set<Listener>()
      listeners.set(id, subscribers)
      subscribers.add(listener)
      return () => {
        subscribers.delete(listener)
        if (!subscribers.size) listeners.delete(id)
      }
    },
    setApps(entries: readonly RunningAppEntry[]) {
      const next = new Map(entries.map(entry => [entry.id, entry]))
      const changes = new Map<string, undefined>()
      for (const [id, entry] of apps) {
        const replacement = next.get(id)
        if (
          !replacement ||
          entry.path !== replacement.path ||
          entry.target_path !== replacement.target_path
        ) {
          if (states.has(id)) changes.set(id, undefined)
        }
      }
      if (changes.size || apps.size !== next.size) emptyPending = false
      apps = next
      publish(changes)
    },
    applySnapshot(snapshot: States | null) {
      if (snapshot === null) return
      const next = new Map<string, RunningAppState>()
      for (const [id, state] of Object.entries(snapshot)) {
        if (apps.has(id) && (state === 'background' || state === 'foreground')) next.set(id, state)
      }
      // Defer a wholesale clear until two successful scans agree. A null result
      // from a hidden window does not count as an observation.
      if (!next.size && states.size && !emptyPending) {
        emptyPending = true
        return
      }
      emptyPending = false
      const changes = new Map<string, RunningAppState | undefined>()
      for (const [id, state] of next) {
        if (states.get(id) !== state) changes.set(id, state)
      }
      for (const id of states.keys()) {
        if (!next.has(id)) changes.set(id, undefined)
      }
      publish(changes)
    },
  }
}
