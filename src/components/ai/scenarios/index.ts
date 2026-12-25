import { int, obj, opt, str } from '@earendil-works/pi-schema'
import { compareLayouts } from '../../layout-library/versions'
import { safeLabel } from '../resources/library/model'
import {
  checkScope,
  refuse,
  success,
  type CapabilityRegistry,
  type ExecutionRequest,
  type OperationContext,
} from '../contracts/index'
import { compareScenarios, scenarioTargets, type Scenario, type ScenarioState } from './store'
import type { ScenarioService } from './service'
export * from './store'
export * from './preview'
export * from './service'
export { scenarioMessages } from './messages'

const descriptions = {
  'scene.list': '查询场景方案 / List scenarios',
  'scene.compare': '比较场景方案 / Compare scenarios',
  'scene.preview': '预览切换场景 / Preview scenario switch',
  'scene.save': '请求命名保存当前场景 / Request saving a scenario',
  'scene.copy': '请求复制场景 / Request copying a scenario',
} as const
type Operation = keyof typeof descriptions
function metadata(id: Operation) {
  const read = id === 'scene.list' || id === 'scene.compare'
  return {
    id,
    description: descriptions[id],
    aliases: descriptions[id].split(' / '),
    version: 1,
    objectTypes: ['scene'],
    dependencies: id === 'scene.list' ? [] : ['scene.list'],
    risk: read ? ('L0' as const) : ('L1' as const),
    previewable: !read,
    recoverable: id === 'scene.preview',
  }
}
export const scenarioCoverage = (Object.keys(descriptions) as Operation[]).map(
  id =>
    ({
      key: id,
      entry: descriptions[id],
      capabilities: [id],
      desktopGoCli: [id],
      authorization: {
        risk: metadata(id).risk,
        handling: metadata(id).risk === 'L0' ? 'read' : 'preview-only',
      },
      priority: 'P2',
      gap: null,
      tests: ['PRO-01', `scenarios.test.js:${id}`],
    }) as const
)
export function layoutComparison(a: Scenario, b: Scenario) {
  return {
    before: a.layout ? a.mode : null,
    after: b.layout ? b.mode : null,
    ...(a.layout && b.layout && a.mode === b.mode ? compareLayouts(a.layout, b.layout) : {}),
  }
}
/** Registry gets an immutable, authorized task snapshot. No raw scene, layout, settings or approvals leave the host. */
export function registerScenarioCapabilities(
  registry: CapabilityRegistry,
  service: ScenarioService,
  snapshot: ScenarioState,
  review: (intent: { name: string; copy?: string }, request: ExecutionRequest) => boolean,
  present?: (view: import('./preview').ScenarioPreview, request: ExecutionRequest) => boolean
) {
  const state = structuredClone(snapshot)
  const id = str({ minLength: 42, maxLength: 42 }),
    name = str({ minLength: 1, maxLength: 40 })
  const find = (key: string) => state.scenarios.find(s => s.id === key)
  const allowed = (context: OperationContext, s: Scenario) =>
    !context.locked || context.selectedIds.includes(s.id)
  const current = async (r: ExecutionRequest) =>
    (await service.read()).revision === state.revision && !r.signal.aborted
  const unregister = [
    registry.register({
      ...metadata('scene.list'),
      parameters: obj({
        offset: opt(int({ minimum: 0, maximum: 100000 })),
        limit: opt(int({ minimum: 1, maximum: 30 })),
      }),
      resolve: (_, context) =>
        success([
          'scenes',
          ...state.scenarios
            .filter(s => allowed(context, s) && checkScope(context.scope, 'scene.list', [s.id]).ok)
            .map(s => s.id),
        ]),
      async execute({ offset = 0, limit = 10 }, r) {
        if (!(await current(r))) return refuse('conflict')
        const visible = state.scenarios.filter(
          s => allowed(r.context, s) && checkScope(r.context.scope, 'scene.list', [s.id]).ok
        )
        return success({
          items: visible.slice(offset, offset + limit).map(({ id, name }) => ({ id, name })),
          more: visible.length > offset + limit,
        })
      },
    }),
    registry.register({
      ...metadata('scene.compare'),
      parameters: obj({ left: id, right: id }),
      resolve: ({ left, right }, context) => {
        const a = find(left),
          b = find(right)
        return a && b && allowed(context, a) && allowed(context, b)
          ? success([...scenarioTargets(a), ...scenarioTargets(b)])
          : refuse('missing')
      },
      async execute({ left, right }, r) {
        if (!(await current(r))) return refuse('conflict')
        const a = find(left)!,
          b = find(right)!
        return success({
          layout: layoutComparison(a, b),
          changes: compareScenarios(a, b).map(({ group, key }) => ({
            group,
            key: key === 'matchPath' ? 'includeFoldersInMatch' : key,
          })),
        })
      },
    }),
    registry.register({
      ...metadata('scene.preview'),
      parameters: obj({ id }),
      resolve: ({ id }, context) => {
        const s = find(id)
        return s && allowed(context, s) ? success(scenarioTargets(s)) : refuse('missing')
      },
      async execute({ id }, r) {
        if (!(await current(r))) return refuse('conflict')
        const result = await service.preview(r.context, id)
        if (!result.ok) return refuse(result.reason)
        const { plan, notices, blocked } = result.value
        if (!(await current(r)) || (present && !present(result.value, r))) {
          if (plan) await service.cancel(plan)
          return refuse('cancelled')
        }
        return success({
          blocked,
          notices: notices.map(n => n.code),
          ref: plan ? { planId: plan.planId, revision: plan.revision } : null,
        })
      },
    }),
    ...(['scene.save', 'scene.copy'] as const).map(op =>
      registry.register({
        ...metadata(op),
        parameters: obj({ name, copy: opt(id) }),
        resolve: ({ copy, name }, context) => {
          if (!safeLabel(name)) return refuse('invalid')
          if (op === 'scene.save')
            return copy === undefined ? success(['scenes']) : refuse('invalid')
          const s = copy && find(copy)
          return s && allowed(context, s)
            ? success(['scenes', ...scenarioTargets(s)])
            : refuse('missing')
        },
        async execute(args, r) {
          if (!(await current(r))) return refuse('conflict')
          return review(args, r) ? success({ pending: true }) : refuse('unavailable')
        },
      })
    ),
  ]
  return () => unregister.forEach(fn => fn())
}
