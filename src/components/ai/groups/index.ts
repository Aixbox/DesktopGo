import { categoryKey } from '../draftFolders'
import {
  refuse,
  success,
  type CapabilityRegistry,
  type ExecutionRequest,
  type OperationContext,
  type PlanRef,
  type Result,
} from '../contracts/index'
import { protection, publicLabel, type GroupSnapshot } from './baseline'
import {
  descriptions,
  groupSchemas,
  querySchema,
  type GroupActionId,
  type GroupCommand,
  type GroupQuery,
} from './operations'
import { planGroupChange, type GroupChange } from './plan'

export * from './baseline'
export * from './dockProjection'
export * from './plan'
export * from './operations'

export interface GroupHost {
  /** Read a task-local immutable revision. Update baseline on any relevant external change. */
  read(context: OperationContext): GroupSnapshot | null
  /** Local draft only. CAS on before.planId/revision, baseline, geometry and layoutRevision;
   * reject revoked/aborted requests, deduplicate callId, allocate the new revision in W02. */
  stage(change: GroupChange, request: ExecutionRequest): Result<PlanRef> | Promise<Result<PlanRef>>
}

function query(snapshot: GroupSnapshot, context: OperationContext, args: GroupQuery) {
  const { preview, currentGroupId } = snapshot
  if (preview.mode !== 'scroll') return refuse('unavailable')
  if (
    preview.settings.baseline !== context.baseline ||
    (preview.original?.revision ?? 0) !== preview.layoutRevision ||
    (preview.settings.target.launchpadGridViewMode ?? context.layoutMode) !== preview.mode ||
    (context.layoutMode !== preview.mode &&
      !preview.settings.diffs.some(
        d => d.key === 'launchpadGridViewMode' && d.target === preview.mode
      ))
  )
    return refuse('conflict')
  const { visible } = protection(snapshot, context)
  const { groupId, name, order, offset = 0, limit = 30 } = args
  if (
    [groupId, name, order].filter(x => x !== undefined).length > 1 ||
    (name !== undefined && !name.trim())
  )
    return refuse('invalid')
  const groups = (preview.draft.scrollGroups ?? []).flatMap((g, i) => {
    if (
      !visible(g.id) ||
      (groupId && g.id !== groupId) ||
      (name && categoryKey(g.name) !== categoryKey(name)) ||
      (order && order !== i + 1)
    )
      return []
    const ids = g.itemIds.filter(visible)
    return [
      {
        id: g.id,
        name: publicLabel(g.name),
        icon: g.icon,
        order: i + 1,
        current: g.id === currentGroupId,
        count: ids.length,
        ids,
      },
    ]
  })
  if ((groupId || order) && !groups.length) return refuse('missing')
  const total = groupId ? groups[0].ids.length : groups.length
  const page = groupId ? groups : groups.slice(offset, offset + limit)
  const targetIds = page.map(g => g.id)
  const results = page.map(({ ids, ...group }) => {
    if (!groupId) return group
    const itemIds = ids.slice(offset, offset + limit)
    targetIds.push(...itemIds)
    return { ...group, itemIds }
  })
  return success({
    targetIds,
    output: {
      groups: results,
      total,
      nextOffset: offset + limit < total ? offset + limit : null,
      ambiguous: !!name && total > 1,
    },
  })
}

/** Register only L0 reads and L1 previews. No native write, browser or provider access. */
export function registerGroupCapabilities(registry: CapabilityRegistry, host: GroupHost) {
  const meta = (id: keyof typeof descriptions) => ({
    id,
    description:
      descriptions[id] +
      (id.startsWith('group.')
        ? ' · 仅侧栏，分页请先预览切换 / Sidebar only; first preview switching from paged mode.'
        : ''),
    version: 1,
    aliases: descriptions[id].split(' / '),
    objectTypes: ['sidebar', 'folder', 'icon'],
    dependencies:
      id === 'group.query' || id === 'layout.arrange' || id === 'folder.create'
        ? []
        : ['group.query'],
  })
  // Registry clones arguments per invocation. Bind the authorized result to that exact
  // invocation so a changing read cannot substitute other members after resolve().
  const reads = new WeakMap<object, string>()
  const unregister = [
    registry.register({
      ...meta('group.query'),
      parameters: querySchema,
      risk: 'L0',
      previewable: false,
      recoverable: false,
      resolve(args, context) {
        const state = host.read(context)
        if (!state) return refuse('unavailable')
        const result = query(state, context, args)
        if (!result.ok) return result
        reads.set(args, JSON.stringify(result.value))
        return success(result.value.targetIds)
      },
      async execute(args, { context }) {
        const state = host.read(context)
        if (!state) return refuse('unavailable')
        const result = query(state, context, args)
        if (!result.ok) return result
        if (reads.get(args) !== JSON.stringify(result.value)) return refuse('conflict')
        return success(result.value.output)
      },
    }),
  ]
  for (const id of Object.keys(groupSchemas) as GroupActionId[]) {
    const resolved = new WeakMap<object, GroupChange>()
    unregister.push(
      registry.register({
        ...meta(id),
        parameters: groupSchemas[id],
        risk: 'L1',
        previewable: true,
        recoverable: true,
        resolve(args, context) {
          const state = host.read(context)
          if (!state) return refuse('unavailable')
          const result = planGroupChange(state, context, { id, args } as GroupCommand)
          if (!result.ok) return refuse(result.reason)
          resolved.set(args, result.value)
          return success(result.value.targetIds)
        },
        async execute(args, request) {
          const change = resolved.get(args)
          const current = host.read(request.context)
          if (!change || !current) return refuse('unavailable')
          const check = planGroupChange(current, request.context, { id, args } as GroupCommand)
          if (!check.ok) return refuse(check.reason)
          if (JSON.stringify(check.value) !== JSON.stringify(change)) return refuse('conflict')
          const { diffs, createdIds, migrations, unresolved, before } = change
          if (request.signal.aborted) return refuse('cancelled')
          const ref = diffs.length
            ? await host.stage(change, request)
            : success({ planId: before.planId, revision: before.revision })
          if (!ref.ok) return refuse(ref.reason)
          return success({
            planId: ref.value.planId,
            revision: ref.value.revision,
            createdIds,
            migrations,
            unresolved,
            // Local summaries may contain private labels. Expose only structured progress;
            // the UI gets the full before/after from stage, never via the model channel.
            diffs: diffs.map(({ id, capabilityId, dependsOn, risk, targetIds }) => ({
              id,
              capabilityId,
              dependsOn,
              risk,
              targetIds,
            })),
            next: diffs.length ? 'preview' : 'review',
          })
        },
      })
    )
  }
  return () => unregister.forEach(remove => remove())
}
