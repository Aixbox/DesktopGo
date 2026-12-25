import { int, obj, opt, oneOf } from '@earendil-works/pi-schema'
import type { ActionDiff } from '../../plans'
import {
  refuse,
  success,
  type CapabilityRegistry,
  type ExecutionRequest,
  type PlanRef,
  type Result,
} from '../../contracts/index'
import { catalog, categorySchema, iconIds, key, safeLabel } from './rules'
import { CATEGORY_TABLE, targets, type CategoryService } from './service'

export * from './service'
export type { CategoryCommand, Patch } from './rules'
export { categoryMessages } from './messages'

/** Only read and draft capabilities. Route returned actions through W02, never direct execution. */
export function registerCategoryCapabilities(
  registry: CapabilityRegistry,
  service: CategoryService,
  stage?: (diff: ActionDiff, request: ExecutionRequest) => Promise<Result<PlanRef>>
) {
  const query = registry.register({
    id: 'resources.categories.query',
    version: 1,
    description: '查询应用分类与指定可见应用的规则 / List categories and rules for visible apps',
    aliases: ['分类表', '知识库', 'categories'],
    objectTypes: ['categoryTable', 'visibleIcon'],
    dependencies: [],
    risk: 'L0',
    previewable: false,
    recoverable: false,
    parameters: obj({
      ids: opt(iconIds),
      offset: opt(int({ minimum: 0 })),
      limit: opt(int({ minimum: 1, maximum: 100 })),
    }),
    resolve: ({ ids = [] }) => success([CATEGORY_TABLE, ...ids]),
    async execute({ ids = [], offset = 0, limit = 30 }, { signal }) {
      const { rows, labels } = catalog(await service.ports.read(), await service.ports.builtins())
      const categories = [...labels.values()].filter(safeLabel)
      const names = await service.names(ids)
      if (signal.aborted) return refuse('cancelled')
      if (names.includes('')) return refuse('protected')
      return success({
        categories: categories.slice(offset, offset + limit),
        total: categories.length,
        items: ids.map((id, i) => {
          const value = rows.find(r => key(r.name) === key(names[i]))?.category
          return { id, category: value && safeLabel(value) ? value : null }
        }),
      })
    },
  })
  const plan = registry.register({
    id: 'resources.categories.plan',
    version: 1,
    description:
      '预览永久名称规则（不动布局）；仅明确要求恢复时用 restore / Draft permanent rules only, restore deleted rules explicitly',
    aliases: ['分类', '合并分类', '记住', '纠正', 'rename', 'assign', 'forget'],
    objectTypes: ['categoryTable', 'visibleIcon'],
    dependencies: ['resources.categories.query'],
    risk: 'L1',
    previewable: true,
    recoverable: true,
    parameters: categorySchema,
    resolve: args => success(targets(args)),
    async execute(args, request): Promise<Result<unknown>> {
      const { context, signal } = request
      const result = await service.plan(args, context)
      if (signal.aborted) {
        if (result.ok && result.value) service.clear(result.value.id, context)
        return refuse('cancelled')
      }
      if (!result.ok) return refuse(result.reason)
      if (stage && result.value) {
        const ref = await stage(result.value, request)
        if (!ref.ok) service.clear(result.value.id, context)
        return ref
      }
      return success(result.value)
    },
  })
  // Never let a model supply/probe a hidden ID. Only the local verified chooser can draft it.
  const visibility = registry.register({
    id: 'resources.visibility.request',
    version: 1,
    description:
      '在本机验证并选择隐藏或恢复的图标 / Verify and select locally, distinct from entry appearance',
    aliases: ['隐藏图标', '恢复隐藏', 'hide', 'unhide'],
    objectTypes: ['personalPicker'],
    dependencies: [],
    risk: 'L1',
    previewable: true,
    recoverable: true,
    parameters: obj({ op: oneOf(['hide', 'unhide']) }),
    resolve: () => success(['resources.visibility.picker']),
    async execute({ op }) {
      return success({ next: 'verify-and-select-locally', op })
    },
  })
  return () => {
    visibility()
    plan()
    query()
  }
}

export const categoryCoverage = [
  {
    requirement: 'RES-03',
    priority: 'P1',
    ui: 'CategoryDraftForm / CategoryChanges',
    operations: [
      'resources.categories.query',
      'resources.categories.plan',
      'resources.categories.edit',
    ],
    authorization: 'table + visible IDs; confirm global name rules',
    test: 'categories.test.js',
    cli: 'DesktopGo CLI via W02',
  },
  {
    requirement: 'RES-03',
    priority: 'P1',
    gap: 'Protected: never enumerate hidden IDs or accept credentials through tools',
    ui: 'VisibilityChooser',
    operations: ['resources.visibility.request', 'resources.visibility.edit'],
    authorization: 'local PIN + L4',
    test: 'visibility.test.js',
    cli: 'local chooser only; no hidden enumeration',
  },
  {
    requirement: 'SET-02',
    priority: 'P1',
    gap: 'Personal appearance is edited only in the trusted settings editor',
    ui: 'HiddenEntryAppearanceButton',
    operations: ['settings.query', 'settings.plan'],
    authorization: 'showHiddenIconsEntry via W04/W05; hiddenIconsEntryAppearance personal editor',
    test: 'visibility.test.js',
    cli: 'no private images',
  },
] as const
