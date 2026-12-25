import type { ActionDiff } from '../plans/index'
import { ensure } from '../plans/journal'
import { changedLayoutImpacts } from '../preferences/layoutImpacts'
export { normalizedWidget } from '../preferences/layoutImpacts'

export function layoutImpacts(
  action: ActionDiff,
  pair: Parameters<typeof changedLayoutImpacts>[0]
) {
  ensure(action.capabilityId === 'scene.layout' && pair.mode === action.before, 'conflict')
  const impacts = changedLayoutImpacts(pair)
  const allowed = new Set(action.targetIds)
  ensure(
    impacts.every(({ id }) => allowed.has(id)),
    'protected'
  )
  return impacts
}
