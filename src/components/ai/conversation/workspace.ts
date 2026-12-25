import { arr, bool, int, obj, opt, str } from '@earendil-works/pi-schema'
import {
  checkScope,
  refuse,
  success,
  type Answer,
  type Authority,
  type CapabilityRegistry,
  type ChangePlan,
  type Clarification,
  type ExecutionRequest,
  type LayoutDraft,
  type OperationContext,
  type SettingDiff,
  type SettingsDraft,
} from '../contracts/index'
import {
  registerGroupCapabilities,
  publicLabel,
  type GroupSnapshot,
  type GroupChange,
} from '../groups/index'
import {
  createPlanCoordinator,
  type JournalStorage,
  type LayoutPipeline,
  type Revision,
} from '../plans/index'
import { ensure, guarded, unwrap } from '../plans/journal'
import { equal } from '../plans/layout'
import {
  planSettings,
  registerSettingsCapabilities,
  type SettingsSnapshot,
  type SettingChange,
} from '../settings/index'
import { createPiHost } from '../runtime/catalog'
import { publicValue } from '../runtime/privacy'
import { registerWidgetCapabilities } from '../resources/widgets/index'
import { webForbidden } from './history'
import { buildLayout, hydrate, summarize } from './layout'
import { settingsOf } from './approval'
import type { Inventory } from './scope'
import { registerScopedLayout, explicitFolder } from './scopedLayout'

export type WorkspaceOptions = {
  context: OperationContext
  backupRequired?:boolean
  classification?: GroupSnapshot['classification']
  destinationId?: string
  authority: Authority
  inventory: Inventory
  settings: SettingsSnapshot
  reserved: Pick<GroupSnapshot, 'reservedFolderId' | 'reservedGroupIds'> & {
    reservedWidgetIds?: string[]
  }
  pipeline?: LayoutPipeline
  measure: LayoutPipeline['measure']
  storage?: JournalStorage
  current: () => boolean
  freshPolicy?: () => Promise<boolean>
  change: (plan: ChangePlan | null) => void
  ask: (question: Clarification, signal: AbortSignal) => Promise<Answer>
}
export function settingsDraft(snapshot: SettingsSnapshot, plan?: ChangePlan | null): SettingsDraft {
  const diffs = plan ? settingsOf(plan) : []
  return {
    version: 1,
    baseline: snapshot.baseline,
    revision: snapshot.revision,
    diffs,
    target: Object.fromEntries(diffs.map(d => [d.key, d.target])),
  }
}
type ProductHook = {
  kind: string
  dispose: () => void
  result: (
    call: import('../contracts').CapabilityCall,
    value: unknown,
    request: ExecutionRequest
  ) => Promise<void>
}
export function createWorkspace(options: WorkspaceOptions) {
  const { inventory, settings, measure, authority, reserved, current } = options
  let context = options.context,
    plan: ChangePlan | null = null,
    group: GroupSnapshot | undefined,
    staged: LayoutDraft | undefined,
    full: LayoutDraft | undefined
  const host = createPiHost(authority)
  let product: ProductHook | undefined
  let preference: string | undefined
  let backupRequired=!!options.backupRequired
  const requiresBackup=()=>backupRequired
  const plans = createPlanCoordinator(
    { authority, resolve: async () => refuse('confirmation-required') },
    {
      storage: options.storage,
      requiresBackup,
      pipeline: options.pipeline ?? {
        measure,
        async build(input) {
          ensure(current() && equal(input.context, context), 'conflict')
          if (input.selected.some(d => d.capabilityId.startsWith('widget.'))) {
            const source = staged ?? input.previous
            ensure(
              source &&
                !source.edits.length &&
                input.selected.length === 1 &&
                equal(source.measurement.geometryKey, input.measurement.geometryKey) &&
                equal(source.original, inventory.layout),
              'conflict'
            )
            return {
              original: source.original,
              mode: source.mode,
              draft: source.draft,
              actions: input.selected,
            }
          }
          return buildLayout(input, inventory, staged, full)
        },
      },
    }
  )
  const assertActive = (request?: ExecutionRequest) =>
    ensure(
      current() && !request?.signal.aborted && (!request || equal(context, request.context)),
      'cancelled'
    )
  async function load(next: ChangePlan | null, resetFull = false) {
    assertActive()
    const draft = settingsDraft(settings, next)
    let preview = next?.state === 'preview' ? unwrap(await plans.preview(next)) : null
    if (
      !preview &&
      context.scope.operations.includes('layout.arrange') &&
      (draft.target.launchpadGridViewMode ?? context.layoutMode) === inventory.mode
    ) {
      const ref = next
        ? { planId: next.planId, revision: next.revision }
        : { planId: context.taskId, revision: 0 }
      const measurement = await measure(draft, ref)
      preview = hydrate(inventory, draft, measurement, ref)
    }
    assertActive()
    if (resetFull) full = preview ?? undefined
    group = preview
      ? {
          ...reserved,
          classification: options.classification,
          preview,
          currentGroupId: context.containerId,
          protectedIds: context.scope.protectedIds,
        }
      : undefined
    plan = next
    options.change(plan)
  }
  async function patch(revision: Revision, request?: ExecutionRequest, reset = false) {
    assertActive(request)
    const original = plan
    const result = original
      ? unwrap(await plans.revise(original, revision))
      : unwrap(await plans.create(context, revision))
    assertActive(request)
    ensure(original === plan, 'conflict')
    await load(result?.state === 'cancelled' ? null : result, reset)
    return result
  }
  async function stage(change: GroupChange, request: ExecutionRequest) {
    return guarded(async () => {
      assertActive(request)
      ensure(group && equal(group.preview, change.before) && !staged, 'conflict')
      const { settings, measurement } = change.preview
      const base = hydrate(inventory, settings, measurement, change.preview)
      const actions = summarize(
        base.draft,
        change.preview.draft,
        context,
        settings,
        change.diffs[0]
      )
      const ids = actions.map(d => d.id)
      const remove = plan?.diffs
        .filter(d => d.kind === 'action' && !ids.includes(d.id))
        .map(d => d.id)
      staged = change.preview
      try {
        const result = await patch(
          { changes: actions, layoutIds: ids, remove, select: ids, settingsVersion: settings },
          request,
          true
        )
        return success({
          planId: result?.planId ?? context.taskId,
          revision: result?.revision ?? 0,
        })
      } finally {
        staged = undefined
      }
    })
  }
  if (context.scope.operations.includes('widget.query'))
    registerWidgetCapabilities(host.registry, {
      read: ctx =>
        current() && equal(context, ctx) && group
          ? { ...group, reservedWidgetIds: reserved.reservedWidgetIds ?? [] }
          : null,
      stage: (change, request) =>
        guarded(async () => {
          assertActive(request)
          ensure(group && equal(group.preview, change.before) && !staged && !plan, 'conflict')
          staged = change.preview
          try {
            const result = await patch(
              {
                changes: change.diffs,
                layoutIds: change.diffs.map(d => d.id),
                settingsVersion: change.preview.settings,
              },
              request,
              true
            )
            ensure(result, 'conflict')
            return success({ planId: result.planId, revision: result.revision })
          } finally {
            staged = undefined
          }
        }),
    })
  const groupHost = {
    read: (ctx: OperationContext) => (current() && equal(ctx, context) ? (group ?? null) : null),
    stage,
  }
  const narrowPaged =
    inventory.mode === 'paged' && (!!context.containerId || context.selectedIds.length > 0)
  registerGroupCapabilities(
    {
      ...host.registry,
      register: cap =>
        narrowPaged && ['layout.arrange', 'folder.create'].includes(cap.id)
          ? () => {}
          : host.register(cap),
    },
    groupHost
  )
  registerScopedLayout(host.registry, groupHost, narrowPaged)
  registerSettingsCapabilities(host.registry, ctx =>
    current() && equal(ctx, context) ? settings : null
  )
  // Only scoped, display-safe labels. Never serialize an icon, raw path, or full settings object.
  function selection(ctx: OperationContext, offset = 0) {
    return inventory.icons
      .filter(
        i =>
          i.name &&
          checkScope(ctx.scope, 'assistant.selection', [i.id]).ok &&
          publicValue([i.id, i.name], ctx.scope.protectedIds)
      )
      .slice(offset, offset + 20)
      .map(i => ({ id: i.id, name: publicLabel(i.name) }))
  }
  host.register({
    id: 'assistant.selection',
    description: '分页读取本次范围图标名称和当前草稿 / Scoped icons and current draft; offset +20',
    aliases: ['icons', '图标', '当前', 'draft'],
    version: 1,
    dependencies: [],
    risk: 'L0',
    objectTypes: ['icon'],
    previewable: false,
    recoverable: false,
    parameters: obj({ offset: opt(int({ minimum: 0 })) }),
    resolve: ({ offset }, ctx) => success(selection(ctx, offset).map(i => i.id)),
    async execute({ offset }, { context: ctx }) {
      const icons = selection(ctx, offset)
      const folder = group && explicitFolder(group.preview.draft, ctx)
      return success({
        icons,
        folder: folder
          ? {
              id: `folder:${folder.id}`,
              name: publicLabel(folder.name),
              count: folder.children.length,
            }
          : null,
        next: icons.length === 20 ? (offset ?? 0) + 20 : null,
        container: ctx.containerId,
        mode: group?.preview.mode ?? ctx.layoutMode,
        settings: plan ? settingsOf(plan).map(d => ({ key: d.key, value: d.target })) : [],
      })
    },
  })
  host.register({
    id: 'assistant.ask',
    description: '询问用户选择或补充信息，不是授权 / Ask a clarifying question, never approval',
    aliases: ['clarify', '澄清'],
    version: 1,
    dependencies: [],
    risk: 'L0',
    objectTypes: ['question'],
    previewable: false,
    recoverable: false,
    parameters: obj({
      prompt: str({ maxLength: 200 }),
      labels: arr(str({ maxLength: 80 }), { maxItems: 12 }),
      multiple: bool(),
    }),
    resolve: () => success([]),
    async execute({ prompt, labels, multiple }, request) {
      const question = {
        taskId: context.taskId,
        questionId: crypto.randomUUID(),
        prompt,
        candidateIds: [],
        options: labels.map((label, i) => ({ id: String(i), label })),
        multiple,
        allowText: true,
        allowSkip: true,
      }
      const answer = await options.ask(question, request.signal)
      assertActive(request)
      return success(answer)
    },
  })
  async function settingsChange(changes: SettingChange[], request: ExecutionRequest) {
    assertActive(request)
    const calculation = unwrap(planSettings(settings, changes))
    const affected = calculation.affected
    const keep = plan ? settingsOf(plan).filter(d => !affected.includes(d.key)) : []
    const combined = keep.length
      ? unwrap(
          planSettings(settings, [
            ...keep.map(d => ({ op: 'set', key: d.key, value: d.target }) as SettingChange),
            ...changes,
          ])
        )
      : calculation
    const { draft, atomicGroups, separateConfirmations } = combined
    if (draft.target.launchpadGridViewMode && context.scope.operations.includes('layout.arrange'))
      ensure(draft.target.launchpadGridViewMode === inventory.mode, 'denied')
    const remove = plan?.diffs
      .filter(
        (d): d is SettingDiff =>
          d.kind === 'setting' &&
          affected.includes(d.key) &&
          !draft.diffs.some(n => n.key === d.key)
      )
      .map(d => d.id)
    const result = await patch(
      {
        changes: draft.diffs,
        settingsVersion: draft,
        atomicGroups,
        separateConfirmations,
        remove,
        select: draft.diffs.map(d => d.id),
      },
      request
    )
    return {
      revision: result?.revision ?? 0,
      changes: draft.diffs.map(d => ({ key: d.key, value: d.target, risk: d.risk })),
    }
  }
  const registry: CapabilityRegistry = {
    ...host.registry,
    async execute(call, request) {
      if (options.freshPolicy && !(await options.freshPolicy())) return refuse('conflict')
      if (
        call.id === 'group.move' &&
        options.destinationId &&
        (call.args as { targetId?: string })?.targetId !== options.destinationId
      )
        return refuse('denied')
      if (
        plan?.diffs.some(
          d =>
            d.kind === 'action' &&
            /^(widget\.|resources\.|entry\.|library\.|search\.)/.test(d.capabilityId)
        ) &&
        host.registry.list().find(c => c.id === call.id)?.risk !== 'L0'
      )
        return refuse('conflict')
      const result = await host.registry.execute(call, request)
      if (options.freshPolicy && !(await options.freshPolicy())) return refuse('conflict')
      if (result.ok && product) {
        const applied = await guarded(async () => {
          await product!.result(call, result.value, request)
          return success(null)
        })
        if (!applied.ok) return refuse(applied.reason)
      }
      if (result.ok && call.id === 'group.move' && options.destinationId) {
        // W03 must authorize children locally. Only report the selected unit and
        // destination to Pi, never leak membership through its structured diff.
        return success({
          revision: plan?.revision ?? 0,
          destinationId: options.destinationId,
          ids: context.selectedIds,
        })
      }
      if (!result.ok || call.id !== 'settings.plan') return result
      return guarded(async () =>
        success(await settingsChange((call.args as { changes: SettingChange[] }).changes, request))
      )
    },
  }
  function bind(instruction = '') {
    // Local intent can remove capabilities but can never issue a grant. Keep the
    // stored plan context intact so a later revision can still preserve other items.
    const allowed = (id: string) => {
      if (id === 'web.lookup' && webForbidden(instruction)) return false
      if (
        id === 'resources.categories.plan' &&
        /不动布局/.test(instruction) &&
        !/只读|只分析|read only/i.test(instruction)
      )
        return true
      if (/只查用途|只读|只分析|不动布局|先别删|lookup only|read only/i.test(instruction))
        return (
          registry.list().some(c => c.id === id && c.risk === 'L0') ||
          [
            'assistant.selection',
            'assistant.ask',
            'settings.query',
            'resources.icons.audit',
            'resources.categories.query',
            'widget.query',
            'library.list',
            'library.compare',
            'group.query',
            'web.lookup',
          ].includes(id)
        )
      if (/只排版|仅排版|layout only/i.test(instruction))
        return [
          'assistant.selection',
          'assistant.ask',
          'group.query',
          'layout.arrange',
          'group.sort',
        ].includes(id)
      if (/只改名|仅改名|rename only/i.test(instruction))
        return [
          'assistant.selection',
          'assistant.ask',
          'group.query',
          'group.edit',
          'folder.rename',
          'entry.rename.preview',
          'library.rename',
        ].includes(id)
      return (
        id !== 'folder.create' ||
        !/不建文件夹|不要文件夹|不创建文件夹|no folders/i.test(instruction)
      )
    }
    const continuation =
      plan && !options.pipeline && !context.scope.operations.includes('resources.icons.audit')
        ? host.remember(plan.context, {
            readOperation: 'assistant.selection',
            version: 1,
            targetIds: [...new Set(plan.confirmations.flatMap(c => c.targetIds))],
            constraints: ['Dock unchanged. Preserve manual moves.'],
            plan,
          })
        : undefined
    return {
      ...host.bind(context, {
        continuation,
        budget: () => current(),
        restrict(ctx) {
          continuation?.forget()
          product?.dispose()
          context = ctx
          const discarded = plan
          plan = null
          full = undefined
          if (group && group.preview.mode === ctx.layoutMode) {
            const preview = hydrate(inventory, settingsDraft(settings), group.preview.measurement, {
              planId: context.taskId,
              revision: 0,
            })
            group = { ...group, preview, protectedIds: ctx.scope.protectedIds }
          } else group = undefined
          options.change(null)
          if (discarded) void plans.cancel(discarded)
        },
        references: () => [
          ...(product
            ? [
                `Active local tools: ${product.kind}. Discover them first. Local clicks only for effects.`,
              ]
            : []),
          ...(preference ? [preference] : []),
          `Only local approval. Preserve Dock and manual edits. Target ${inventory.mode}.`,
          ...(options.destinationId ? [`Destination ID: ${options.destinationId}`] : []),
          'assistant.selection for IDs; settings.plan before group.query. assistant.ask for ambiguity.',
          ...context.selectedIds.slice(0, 4),
        ],
      }),
      authority: {
        ...authority,
        current: (check: Parameters<Authority['current']>[0]) =>
          allowed(check.capability.id) ? authority.current(check) : refuse('denied'),
      },
      registry: {
        ...registry,
        execute: (...args: Parameters<CapabilityRegistry['execute']>) =>
          allowed(args[0].id) ? registry.execute(...args) : Promise.resolve(refuse('denied')),
        validate: (...args: Parameters<CapabilityRegistry['validate']>) =>
          allowed(args[0].id) ? registry.validate(...args) : Promise.resolve(refuse('denied')),
      },
    }
  }
  return {
    plans,
    requiresBackup,
    lockBackup(){backupRequired=true},
    registry,
    load,
    stage,
    patch,
    bind,
    group: () => group,
    plan: () => plan,
    context: () => context,
    historyIds: () =>
      context.scope.allowedIds.filter(
        id => id !== reserved.reservedFolderId && !reserved.reservedGroupIds.includes(id)
      ),
    settingsChange,
    setProduct(task: ProductHook) {
      product = task
    },
    setPreference(value: string) {
      preference = value
    },
    measure,
  }
}
export {previewHost} from './previewHost'
export { wantsBackup, pinBackup } from '../product/backup/gate'
export async function prepareProduct(input: import('../product/task').ProductInput) {
  const { attachProduct } = await import('../product/task')
  return attachProduct(input)
}
export async function groupingDefault(policy: import('../preferences').PreferencePolicy) {
  const { scenarioPreference, readScenarios } = await import('../scenarios/store')
  return scenarioPreference(policy, (await readScenarios()).rules, 'grouping')?.choice
}
export type Workspace = ReturnType<typeof createWorkspace>
