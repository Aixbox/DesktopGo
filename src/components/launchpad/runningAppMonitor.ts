import type { RunningAppUpdate } from './runningAppStatusService'

const ACTIVE_MS = 1500
const IDLE_MS = 8000
const COVERED_MS = 20000
const INTERACTION_MS = 10000

type Reason = 'foreground' | 'refresh'

/** The clock is injectable so tests can drive the async handoff without sleeping. */
export function createRunningAppMonitor(
  read: (foregroundOnly: boolean) => Promise<RunningAppUpdate | null>,
  publish: (states: RunningAppUpdate['states']) => void,
  clock: Pick<Window, 'setTimeout' | 'clearTimeout'> = window,
  now: () => number = Date.now
) {
  let activeUntil = 0
  let paused = true
  let disposed = false
  let pending = false
  let queued: Reason | undefined
  let timer: number | undefined
  let due = Infinity
  let scheduled: Reason | undefined
  let lastFull = -Infinity
  let generation = 0
  function cancel() {
    clock.clearTimeout(timer)
    timer = undefined
    due = Infinity
    scheduled = undefined
    queued = undefined
  }
  function schedule(reason: Reason, delay: number) {
    if (disposed || paused) return
    if (pending) {
      if (queued !== 'refresh') queued = reason
      return
    }
    if (due <= now() + delay) {
      if (reason === 'refresh') scheduled = reason
      return
    }
    // A foreground event must not downgrade a queued full launch refresh.
    if (scheduled === 'refresh' && due - now() <= 250) reason = 'refresh'
    cancel()
    due = now() + delay
    scheduled = reason
    timer = clock.setTimeout(() => void refresh(scheduled ?? 'refresh'), delay)
  }
  async function refresh(reason: Reason) {
    if (disposed || paused) return
    due = Infinity
    scheduled = undefined
    pending = true
    const started = generation
    let interval = IDLE_MS
    try {
      const fast = reason === 'foreground' && now() - lastFull < IDLE_MS
      const result = await read(fast)
      if (paused || disposed || started !== generation) return
      if (!result) {
        if (!queued) paused = true
        return
      }
      if (!fast) lastFull = now()
      publish(result.states)
      interval = now() < activeUntil ? ACTIVE_MS : result.covered ? COVERED_MS : IDLE_MS
    } catch {
      // Keep the last valid snapshot. Retry with the full identity list.
    } finally {
      pending = false
      const next = queued
      queued = undefined
      const untilFull = Math.max(0, lastFull + interval - now())
      const nextDelay = reason === 'foreground' && lastFull > -Infinity ? untilFull : interval
      schedule(next ?? 'refresh', next ? 100 : nextDelay)
    }
  }
  return {
    show() {
      paused = false
      schedule('refresh', 0)
    },
    hide() {
      generation++
      paused = true
      activeUntil = 0
      cancel()
    },
    interact() {
      if (paused || disposed) return
      const idle = now() >= activeUntil
      activeUntil = now() + INTERACTION_MS
      if (idle) schedule('refresh', 100)
    },
    changed(launched: boolean) {
      if (launched) activeUntil = now() + INTERACTION_MS
      schedule(launched ? 'refresh' : 'foreground', launched ? 250 : 100)
    },
    dispose() {
      disposed = true
      cancel()
    },
  }
}
