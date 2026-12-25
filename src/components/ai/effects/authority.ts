import {
  checkScope,
  refuse,
  success,
  type Authority,
  type AuthorizationCheck,
  type SettingDiff,
} from '../contracts/index'
import type { EffectAuthority } from './index'

type PlanArgs = {
  direction: 'submit' | 'undo' | 'inspect'
  planId: string
  revision: number
  diff: SettingDiff
  crossMode: boolean
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
/** One per trusted W02 operation. W02 sends only the first check to apply(group).
 * Retain each separate successful consume, never infer approval for its siblings.
 * Discard this binding after the operation (including any synchronous rollback). */
export function createPlanEffectAuthority(source: Authority) {
  const checks = new Map<string, AuthorizationCheck>()
  const consumed = new Set<string>()
  function remember(check: AuthorizationCheck, approved: boolean) {
    const args = check.args as PlanArgs
    if (
      check.capability.id !== 'settings.apply' ||
      args?.diff?.kind !== 'setting' ||
      args.direction === 'inspect'
    )
      return
    const id = args.diff.id
    const previous = checks.get(id)
    if (
      !previous ||
      previous.callId !== check.callId ||
      !same(previous.args, check.args) ||
      !same(previous.confirmation, check.confirmation) ||
      !same(previous.context, check.context)
    )
      consumed.delete(id)
    checks.set(id, { ...structuredClone({ ...check, signal: undefined }), signal: check.signal })
    if (approved) consumed.add(id)
  }
  const authority: Authority = {
    now: () => source.now(),
    current(check) {
      const result = source.current(check)
      if (result.ok) remember(check, false)
      return result
    },
    consume(check) {
      const result = source.consume(check)
      if (result.ok) remember(check, true)
      return result
    },
  }
  const effects: EffectAuthority = {
    current(d, request, restoring) {
      const check = checks.get(d.id)
      if (!check || check.callId !== request.callId || !same(check.context, request.context))
        return refuse('denied')
      const args = check.args as PlanArgs
      if (
        !same(args.diff, d) ||
        (!restoring && args.direction !== 'submit') ||
        check.capability.risk !== d.risk
      )
        return refuse('conflict')
      const live = source.current({ ...check, signal: request.signal })
      if (!live.ok) return live
      const grant = live.value
      if (
        grant.callerId !== request.context.callerId ||
        grant.version !== request.context.authorizationVersion
      )
        return refuse('denied')
      if (grant.expiresAt <= source.now()) return refuse('expired')
      const scope = checkScope(grant.scope, 'settings.apply', [d.key])
      if (!scope.ok) return scope
      if (args.crossMode && !grant.scope.operations.includes('layout.crossMode'))
        return refuse('protected')
      const a = check.confirmation
      if (a) {
        if (!consumed.has(d.id) || a.planId !== args.planId || a.revision !== args.revision)
          return refuse('confirmation-required')
      } else if (
        args.direction !== 'submit' ||
        !check.capability.automatic ||
        !grant.automaticOperations?.includes('settings.apply')
      )
        return refuse('confirmation-required')
      return success(a)
    },
  }
  return { authority, effects }
}
