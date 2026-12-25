import { int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { refuse, success, type CapabilityRegistry, type OperationContext } from '../contracts/index'
import { categories, catalogKeys, describeSetting, type Category } from './catalog'
import { querySettings, searchSettingKeys, type SettingsSnapshot } from './query'
import { planSettings, settingTargets, settingsPlanSchema } from './plan'

export * from './catalog'
export * from './query'
export * from './plan'
export {
  createWallpaperBindings,
  type LocalWallpaper,
  type LocalWallpaperState,
} from './wallpapers'

const querySchema = obj({
  query: opt(str({ maxLength: 160 })),
  category: opt(oneOf(Object.keys(categories) as Category[])),
  offset: opt(int({ minimum: 0, maximum: 38 })),
  limit: opt(int({ minimum: 1, maximum: 38 })),
})
const aliases = [
  ...new Set(
    catalogKeys.flatMap(k => {
      const d = describeSetting(k)
      return [d.name, d.englishName, ...d.aliases]
    })
  ),
]

/** Host must supply a read-only snapshot per context, including a new baseline on any change
 * to saved/effective settings, resource grants or geometry. No store access or native actions. */
export function registerSettingsCapabilities(
  registry: CapabilityRegistry,
  read: (context: OperationContext) => SettingsSnapshot | null
) {
  function current(context: OperationContext) {
    const snapshot = read(context)
    if (!snapshot) return refuse('unavailable')
    return context.baseline === snapshot.baseline ? success(snapshot) : refuse('conflict')
  }
  const scope = (c: OperationContext) =>
    c.scope.allowedIds.filter(k => !c.scope.protectedIds.includes(k))
  const query = registry.register({
    id: 'settings.query',
    version: 1,
    description: '查询设置、保存值与实际状态 / Inspect settings, saved and effective values',
    aliases,
    objectTypes: ['setting'],
    dependencies: [],
    risk: 'L0',
    previewable: false,
    recoverable: false,
    parameters: querySchema,
    resolve(args, context) {
      return success(searchSettingKeys(args, scope(context)).keys)
    },
    async execute(args, { context }) {
      const state = current(context)
      return state.ok ? success(querySettings(state.value, args, scope(context))) : state
    },
  })
  const validate = registry.register({
    id: 'settings.validate',
    version: 1,
    description:
      '检查设置值、联动与范围并解释错误 / Validate settings and explain limits and dependencies',
    aliases,
    objectTypes: ['setting'],
    dependencies: ['settings.query'],
    risk: 'L1',
    previewable: false,
    recoverable: false,
    parameters: settingsPlanSchema,
    resolve({ changes }) {
      return success(settingTargets(changes))
    },
    async execute({ changes }, { context }) {
      const state = current(context)
      if (!state.ok) return state
      const result = planSettings(state.value, changes)
      return result.ok
        ? success({
            affected: result.value.affected,
            remeasure: result.value.remeasure,
            restartRequired: result.value.restartRequired,
          })
        : result
    },
  })
  const plan = registry.register({
    id: 'settings.plan',
    version: 1,
    description:
      '校验并计算设置草稿，不写入 / Validate and draft settings only; adjust by signed steps',
    aliases,
    objectTypes: ['setting'],
    dependencies: ['settings.query'],
    risk: 'L1',
    previewable: true,
    recoverable: true,
    parameters: settingsPlanSchema,
    resolve({ changes }) {
      return success(settingTargets(changes))
    },
    async execute({ changes }, { context }) {
      const state = current(context)
      if (!state.ok) return state
      return planSettings(state.value, changes)
    },
  })
  return () => {
    plan()
    validate()
    query()
  }
}
