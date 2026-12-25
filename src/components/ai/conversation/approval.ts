import {
  checkScope,
  refuse,
  success,
  type Authority,
  type ChangePlan,
  type ConfirmationScope,
  type OperationContext,
  type PlanDiff,
  type SettingDiff,
} from '../contracts/index'
import { createPlanEffectAuthority } from '../effects/authority'
import { createSettingsEffects, type EffectsPort } from '../effects/index'
import { descriptions } from '../groups/index'
import { createPlanCoordinator, type JournalStorage, type PlanHost } from '../plans/index'
import { equal } from '../plans/layout'
import { operation, targets } from '../plans/planning'
import { checkPreferenceWrite } from '../preferences/index'
import { describeSetting } from '../settings/index'
import { widgetSchemas } from '../resources/widgets/index'
import type { ResourcePorts } from './resources'
import { callerId } from './scope'
import { planImpacts } from './impacts'
import { ensure, unwrap, desktopJournal, type PlanRecord } from '../plans/journal'

export const selected = (plan: ChangePlan) =>
  plan.diffs.filter(d => plan.selectedDiffIds.includes(d.id))
export const settingsOf = (plan: ChangePlan) =>
  selected(plan).filter((d): d is SettingDiff => d.kind === 'setting')
export const requiresSeparate = (d: PlanDiff) => d.risk === 'L3' || d.risk === 'L4'
export function scopeAuthority(
  current: () => OperationContext | undefined,
  expiresAt: number
): Authority {
  return {
    now: Date.now,
    current({ context, signal, capability, targetIds }) {
      const live = current()
      if (!live || signal.aborted || live.callerId !== callerId || !equal(live, context))
        return refuse('denied')
      if (Date.now() >= expiresAt) return refuse('expired')
      const result = checkScope(live.scope, capability.id, targetIds)
      return result.ok
        ? success({ callerId, version: live.authorizationVersion, scope: live.scope, expiresAt })
        : result
    },
    consume: () => refuse('confirmation-required'),
  }
}
// Created only from an explicit final gesture in the trusted card. Approval is
// single-use, bound to the displayed values, not just an ID echoed by a caller.
export async function approve(input: {
  plan: ChangePlan
  direction: 'submit' | 'undo'
  separate: readonly ConfirmationScope[]
  current: () => OperationContext | undefined
  port: EffectsPort
  resources?: ResourcePorts
  storage?: JournalStorage
  signal: AbortSignal
  checkPolicy?: typeof checkPreferenceWrite
  /** CLI host supplies fresh, caller-bound authority, never a dialog or a grant from chat. */
  cliAuthority?: (expiresAt: number) => Authority
  verify: () => Promise<boolean>
}) {
  const {
    direction,
    current,
    port,
    storage,
    signal,
    verify,
    checkPolicy = checkPreferenceWrite,
  } = input
  const plan = structuredClone(input.plan),
    callId = crypto.randomUUID(),
    context = plan.context
  const approvals = plan.confirmations.filter(
    scope => scope.risk === 'L2' || input.separate.some(a => equal(a, scope))
  )
  if (
    approvals.length !== selected(plan).length ||
    (selected(plan).some(d => d.risk === 'L4') &&
      (!input.resources || plan.diffs.length !== 1 || context.mode !== 'collaborate'))
  )
    return refuse('confirmation-required')
  if ((context.source === 'cli') !== Boolean(input.cliAuthority)) return refuse('denied')
  let backedUp = false
  if (direction === 'submit') {
    const row = (await (storage ?? desktopJournal).read()).records.find(
      r => r.plan.planId === plan.planId
    )
    if (row?.backupRequired && input.cliAuthority) return refuse('confirmation-required')
    if (row?.backupRequired && row.plan.state === 'preview') {
      if (!equal(row.plan, plan) || !equal(current(), context) || signal.aborted)
        return refuse('conflict')
      const { requestBackup } = await import('../product/backup/gate')
      backedUp = await requestBackup(plan, signal)
      if (!backedUp || signal.aborted || !equal(current(), context))
        return refuse('confirmation-required')
    }
  }
  const expiresAt = Date.now() + 60000
  const authority = input.cliAuthority?.(expiresAt) ?? scopeAuthority(current, expiresAt)
  const consumed = new Set<string>()
  authority.consume = check => {
    const args = check.args as { direction: string; diff: PlanDiff }
    const d = args.diff
    if (
      check.callId !== callId ||
      args.direction !== direction ||
      !authority.current(check).ok ||
      consumed.has(d.id) ||
      !selected(plan).some(item => equal(item, d)) ||
      !approvals.some(scope => scope.diffIds[0] === d.id && equal(check.confirmation, scope))
    )
      return refuse('denied')
    consumed.add(d.id)
    return success(null)
  }
  const bridge = createPlanEffectAuthority(authority)
  let effects: ReturnType<typeof createSettingsEffects> | undefined
  let record: PlanRecord | undefined
  async function policy() {
    ensure(record, 'missing')
    return checkPolicy(Number(context.baseline.split(':')[0]), await planImpacts(plan, record))
  }
  async function beforeWrite() {
    // Resource confirmations can stay open across several awaits (picker, Web Lock or dialog).
    // Recheck the caller's private catalog/visibility binding after those waits too.
    if (input.resources || input.cliAuthority) ensure(await verify(), 'conflict')
    unwrap(await policy())
    ensure(!signal.aborted && Date.now() < expiresAt && equal(current(), context), 'denied')
  }
  const guardedPort: EffectsPort = {
    read: port.read,
    available: port.available,
    async write(changes, guard, restoring) {
      await beforeWrite()
      guard()
      await port.write(changes, guard, restoring)
    },
  }
  let verified = false
  const host: PlanHost = {
    authority: bridge.authority,
    consumeBackup(p, r) {
      if (
        !backedUp ||
        r.callId !== callId ||
        !equal(p, plan) ||
        !equal(current(), context) ||
        signal.aborted
      )
        return false
      backedUp = false
      return true
    },
    beforeWrite,
    actions: input.resources?.actions,
    inspect: input.resources?.inspect,
    async resolve(row, d, action, request) {
      if (
        action !== direction ||
        !equal(row.plan, plan) ||
        row.settingsVersion?.baseline !== context.baseline
      )
        return refuse('conflict')
      record = row
      if (!verified) {
        if (!(await verify())) return refuse('conflict')
        verified = true
      }
      const live = await policy()
      if (!live.ok) return live
      if (input.resources) {
        if (plan.diffs.length !== 1 || d.kind !== 'action') return refuse('denied')
        return input.resources.resolve(row, d, action, request)
      }
      if (d.kind === 'setting') {
        const info = describeSetting(d.key)
        if (info.risk !== d.risk || info.preview !== d.preview || info.preview === 'none')
          return refuse('denied')
        effects ??= createSettingsEffects(
          guardedPort,
          bridge.effects,
          settingsOf(plan),
          row.receipts
        )
        const check = await effects.check(d, direction)
        if (!check.ok) return check
      } else if (
        !row.layoutIds.includes(d.id) ||
        !row.preview ||
        (d.capabilityId !== 'folder.rename' &&
          !Object.prototype.hasOwnProperty.call(descriptions, d.capabilityId) &&
          !(
            d.capabilityId !== 'widget.query' &&
            Object.prototype.hasOwnProperty.call(widgetSchemas, d.capabilityId)
          )) ||
        d.risk !== 'L2' ||
        d.capabilityVersion !== 1 ||
        d.recovery !== 'undo'
      )
        return refuse('denied')
      return success({
        capability: {
          id: operation(d),
          risk: d.risk,
          version: 1,
          description: operation(d),
          dependencies: [],
          objectTypes: [d.kind],
          aliases: [],
          previewable: d.preview === 'live',
          recoverable: true,
        },
        targetIds: targets(d),
      })
    },
    settings: {
      async apply(diffs, request) {
        return effects ? effects.executor.apply(diffs, request) : refuse('unavailable')
      },
      async compensate(ref, request) {
        return effects ? effects.executor.compensate(ref, request) : refuse('unavailable')
      },
    },
  }
  return createPlanCoordinator(host, { storage }).confirm(
    plan,
    { context, signal, confirmation: null, callId },
    approvals,
    direction
  )
}
