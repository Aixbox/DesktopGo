import { refuse, type CapabilityCall, type Result } from '../../contracts/index'
import type { EntryReview } from './manager'

export function createEntryConfirmation() {
  let current: EntryReview | null = null
  let finish: ((allow: boolean) => void) | undefined
  const listeners = new Set<() => void>()
  function emit() {
    listeners.forEach(fn => fn())
  }
  return {
    read: () => current,
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
        if (!listeners.size) finish?.(false)
      }
    },
    confirm(review: EntryReview, signal: AbortSignal) {
      if (signal.aborted || current || !listeners.size) return Promise.resolve(false)
      return new Promise<boolean>(resolve => {
        current = review
        const cancel = () => finish?.(false)
        finish = allow => {
          signal.removeEventListener('abort', cancel)
          finish = undefined
          current = null
          emit()
          resolve(allow && !signal.aborted)
        }
        signal.addEventListener('abort', cancel, { once: true })
        emit()
      })
    },
    decide(review: EntryReview, allow: boolean, event: Event) {
      if (current === review && (!allow || event.isTrusted)) finish?.(allow)
    },
  }
}
export type EntryConfirmation = ReturnType<typeof createEntryConfirmation>
/** Each independent file gets a fresh baseline after the previous plan has settled.
 * An unknown outcome stops processing; never retry a timed-out native operation. */
export async function runEntryBatch(
  calls: readonly CapabilityCall[],
  run: (call: CapabilityCall, signal: AbortSignal) => Promise<Result<unknown>>,
  signal: AbortSignal
) {
  const results: Result<unknown>[] = []
  let stopped = false
  for (const call of calls) {
    if (signal.aborted || stopped) {
      results.push(refuse('cancelled'))
      continue
    }
    const item = await run(call, signal).catch(() => refuse('partial'))
    results.push(item)
    if (
      !item.ok &&
      ['partial', 'timeout', 'expired', 'denied', 'protected', 'cancelled'].includes(item.reason)
    )
      stopped = true
  }
  return results
}
