import {
  refuse,
  success,
  type CapabilityRegistry,
  type ExecutionRequest,
  type OperationContext,
  type PlanRef,
  type Result,
} from '../../contracts/index'
import {
  widgetMessages,
  widgetSchemas,
  type WidgetAction,
  type WidgetChange,
  type WidgetCommand,
  type WidgetSnapshot,
} from './operations'
import { planWidgetChange, queryWidgets } from './plan'
export * from './operations'
export * from './plan'
export { pageId } from './grid'

export interface WidgetHost {
  /** W03 durable measured draft plus host reservations and protection. Pages use page:1, page:2, ... */
  read(context: OperationContext): WidgetSnapshot | null
  /** W02 draft CAS only. Verify before, baseline, grant, reservation, abort and callId atomically.
   * Formal writes/undo require the unified plan gateway, never this callback. */
  stage(change: WidgetChange, request: ExecutionRequest): Result<PlanRef> | Promise<Result<PlanRef>>
}
export function registerWidgetCapabilities(registry: CapabilityRegistry, host: WidgetHost) {
  const remove = (Object.keys(widgetSchemas) as WidgetAction[]).map(id => {
    const read = id === 'widget.query'
    const pending = new WeakMap<object, string>()
    function resolve(args: object, context: OperationContext) {
      const state = host.read(context)
      if (!state) return refuse('unavailable')
      const command = { id, args } as WidgetCommand
      return command.id === 'widget.query'
        ? queryWidgets(state, context, command.args)
        : planWidgetChange(state, context, command)
    }
    return registry.register({
      id,
      version: 1,
      aliases: widgetMessages[id],
      description:
        widgetMessages[id].join(' / ') +
        ' · 分页 page,row,column；侧栏 groupId,position（从 1 开始） / Paged: page,row,column; sidebar: groupId,position (1-based).',
      objectTypes: ['widget', 'page', 'sidebar'],
      dependencies: read ? [] : ['widget.query'],
      parameters: widgetSchemas[id],
      risk: read ? 'L0' : 'L1',
      previewable: !read,
      recoverable: !read,
      resolve(args, context) {
        const result = resolve(args, context)
        if (!result.ok) return refuse(result.reason)
        pending.set(args, JSON.stringify(result.value))
        return success(result.value.targetIds)
      },
      async execute(args, request): Promise<Result<unknown>> {
        const result = resolve(args, request.context)
        if (!result.ok) return refuse(result.reason)
        if (pending.get(args) !== JSON.stringify(result.value)) return refuse('conflict')
        if (request.signal.aborted) return refuse('cancelled')
        if ('output' in result.value) return success(result.value.output)
        const change = result.value
        const { before, diffs, blocked, alternatives, createdIds } = change
        const ref = diffs.length ? await host.stage(change, request) : success(before)
        if (!ref.ok) return refuse(ref.reason)
        return success({
          planId: ref.value.planId,
          revision: ref.value.revision,
          createdIds,
          blocked,
          alternatives,
          next: blocked
            ? alternatives.length
              ? 'choose-position'
              : 'review-space'
            : diffs.length
              ? 'preview'
              : 'review',
          diffs: diffs.map(({ id, capabilityId, risk, targetIds, dependsOn }) => ({
            id,
            capabilityId,
            risk,
            targetIds,
            dependsOn,
          })),
        })
      },
    })
  })
  return () => remove.forEach(unregister => unregister())
}
