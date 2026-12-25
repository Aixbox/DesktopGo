import { ensure } from '../plans/journal'
import {
  checkScope,
  refuse,
  success,
  type Authority,
  type OperationContext,
} from '../contracts/index'
import { equal } from '../plans/layout'

// In-memory only. A new main window, different parent process or explicit revocation
// cannot inherit the old task namespace. A grant covers exactly one bridge request.
const sessions = new Map<string, string>()
export function revoke(caller: string) {
  ensure(/^cli:\d+:\d+$/.test(caller), 'denied')
  sessions.delete(caller)
}
// This only identifies the owner. It never authorizes a business write: review()
// and executeLayout() separately bind local consent to the exact plan and direction.
export function readLease(caller: string) {
  ensure(/^cli:\d+:\d+$/.test(caller), 'denied')
  const callerId = sessions.get(caller) ?? `${caller}:${crypto.randomUUID()}`
  sessions.set(caller, callerId)
  const expiresAt = Date.now() + 80000
  const check = () => {
    ensure(sessions.get(caller) === callerId, 'denied')
    ensure(Date.now() < expiresAt, 'expired')
  }
  return { callerId, check, expiresAt }
}
export type Lease = ReturnType<typeof readLease>
export function authorityFor(
  lease: Lease,
  context: OperationContext,
  until = lease.expiresAt
): Authority {
  return {
    now: Date.now,
    consume: () => refuse('confirmation-required'),
    current(check) {
      try {
        lease.check()
      } catch {
        return refuse('denied')
      }
      if (
        check.signal.aborted ||
        !equal(check.context, context) ||
        context.source !== 'cli' ||
        context.callerId !== lease.callerId
      )
        return refuse('denied')
      const result = checkScope(context.scope, check.capability.id, check.targetIds)
      return result.ok
        ? success({
            callerId: lease.callerId,
            version: context.authorizationVersion,
            scope: context.scope,
            expiresAt: Math.min(until, lease.expiresAt),
          })
        : result
    },
  }
}
