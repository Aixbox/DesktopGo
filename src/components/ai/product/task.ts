import { obj } from '@earendil-works/pi-schema'
import {
  checkScope,
  success,
  refuse,
  type Authority,
  type CapabilityCall,
  type ExecutionRequest,
} from '../contracts/index'
import { preferenceTopics } from '../agentMemory'
import {
  registerPreferenceCapabilities,
  preferenceTarget,
  type PreferencePolicy,
  type PreferenceProposal,
} from '../preferences/index'
import { pinnedIds } from '../conversation/inventory'
import type { Workspace } from '../conversation/workspace'
import type { Inventory } from '../conversation/scope'
import type { SettingsSnapshot } from '../settings/index'
import type { createDesktopSettingsHost } from '../effects/wallpaperHost'
import { ensure, unwrap } from '../plans/journal'
import { equal } from '../plans/layout'
import type { WebTask } from '../web/task'
import { createSkillStore } from '../skills/store'
import { registerSkillCapabilities } from '../skills/capabilities'
import { registerSearchCapabilities, searchCapabilities } from './search/register'
import { preferenceKeys, toSearchPlan } from './search/options'
import type { SearchView } from './search/service'
import { createBackupFlow, backupTarget, type BackupStatus } from './backup/flow'
import { modelUpdateCapabilities } from './modelUpdate/service'
import { registerHelp, modelDesk, type ModelState, type HelpState } from './local'
import { createScenes } from './scenes'
import { createVisual } from './visual'

export type ProductKind =
  | 'help'
  | 'search'
  | 'backup'
  | 'models'
  | 'skills'
  | 'scenes'
  | 'preferences'
  | 'visual'
  | 'automation'
export type ProductInput = {
  kind: ProductKind
  ws: Workspace
  authority: Authority
  inventory: Inventory
  policy: PreferencePolicy
  settings: SettingsSnapshot
  host: ReturnType<typeof createDesktopSettingsHost>
  signal: AbortSignal
  valid: () => boolean
  verify: () => Promise<boolean>
  english: boolean
  web: () => WebTask | undefined
  show: () => Promise<void>
  showScene: (ref: import('../contracts').PlanRef) => Promise<void>
  clearPreview: () => Promise<void>
  notify: () => void
}
export type ProductTask = Awaited<ReturnType<typeof attachProduct>>
export type ProductState = HelpState &
  ModelState & {
    view?: SearchView | null
    backup?: BackupStatus
    proposal?: PreferenceProposal
    steps?: { step: string; status: string; reason?: string }[]
    intent?: { name: string; copy?: string }
    scenePreview?: import('../scenarios/preview').ScenarioPreview
    notice?: string
    nextOffset?: number | null
  }
export const localOnlyActions = {
  visual: '壁纸配色 / Analyze current wallpaper locally',
  automation: '自动整理和建议 / Review automation and suggestions',
  backup: '备份或恢复 / Back up or restore in settings',
  models: '更新及模型切换 / Review updates or switch model locally',
}
export async function attachProduct(input: ProductInput) {
  const { kind, ws, authority, inventory, english, notify } = input
  const context = ws.context(),
    registry = ws.registry
  const stop = new AbortController(),
    signal = AbortSignal.any([input.signal, stop.signal])
  const live = () => !signal.aborted && input.valid() && ws.context() === context
  const state: ProductState = {}
  const show = (patch: ProductState) => {
    if (live()) {
      Object.assign(state, patch)
      notify()
    }
  }
  const off: (() => void)[] = []
  const dispose = () => {
    stop.abort()
    off.splice(0).forEach(f => f())
  }
  input.signal.addEventListener('abort', dispose, { once: true })
  const request = (): ExecutionRequest => ({
    context,
    signal,
    callId: crypto.randomUUID(),
    confirmation: null,
  })
  function grant(ids: string[], ops: string[]) {
    const scope = context.scope
    context.scope = {
      ...scope,
      allowedIds: [...new Set([...scope.allowedIds, ...ids])],
      operations: [...new Set([...scope.operations, ...ops])],
    }
  }
  async function call(id: string, args: unknown = {}) {
    ensure(live() && (await input.verify()) && live(), 'conflict')
    return unwrap(await registry.execute({ id, args, version: 1 }, request()))
  }
  let search: ReturnType<typeof registerSearchCapabilities> | undefined,
    models: ReturnType<typeof modelDesk> | undefined,
    store: ReturnType<typeof createSkillStore> | undefined,
    scenes: Awaited<ReturnType<typeof createScenes>> | undefined,
    visual: Awaited<ReturnType<typeof createVisual>> | undefined
  try {
    if (kind === 'help') {
      grant(['help'], ['help.search', 'help.diagnose'])
      off.push(registerHelp(registry, english, show))
    }
    if (kind === 'preferences') {
      grant(preferenceTopics.map(preferenceTarget), ['preferences.query', 'preferences.plan'])
      off.push(
        registerPreferenceCapabilities(registry, {
          current: (r, id, target) =>
            live() && equal(r.context, context) && !r.signal.aborted
              ? checkScope(context.scope, id, [target])
              : refuse('denied'),
          review: (proposal, r) => {
            if (!live() || r.signal.aborted) return false
            show({ proposal })
            return true
          },
        })
      )
    }
    if (kind === 'search') {
      grant(
        ['search.local', ...preferenceKeys.map(k => `search.${k}`)],
        Object.values(searchCapabilities).map(c => c.id)
      )
      search = registerSearchCapabilities(registry, {
        authority,
        show: view => show({ view }),
        visible: (hit, ctx) =>
          live() &&
          equal(ctx, context) &&
          checkScope(ctx.scope, 'search.local', ['search.local']).ok &&
          !!hit.name &&
          /^[a-z]:\\/i.test(hit.path),
      })
      off.push(search.dispose)
    }
    if (kind === 'models') {
      const caps = Object.values(modelUpdateCapabilities)
      grant(
        caps.flatMap(c => [...c.objectTypes]),
        caps.map(c => c.id)
      )
      models = modelDesk(registry, authority, request, show, english,ws.requiresBackup)
      off.push(models.dispose)
    }
    if (kind === 'backup') {
      grant([backupTarget], ['backup.status'])
      const flow = createBackupFlow(authority)
      off.push(flow.register(registry))
      show({ backup: await flow.status() })
    }
    if (kind === 'skills') {
      store = createSkillStore(undefined,undefined,()=>live()&&!ws.requiresBackup()&&context.mode==='collaborate')
      const rows = unwrap(store.list())
      grant(
        rows.map(s => s.id),
        ['skills.search', 'skills.load', 'skills.preview']
      )
      let remaining = 32
      off.push(
        registerSkillCapabilities(registry, {
          store,
          current: ctx =>
            live() && equal(ctx, context)
              ? {
                  signal,
                  dockIds: pinnedIds(inventory.layout),
                  web: input.web(),
                  budget: (_, id) =>
                    live() && context.scope.operations.includes(id) && remaining-- > 0,
                }
              : null,
        })
      )
    }
    if (kind === 'scenes') {
      scenes = await createScenes(
        { ...input, signal, valid: live },
        intent => show({ intent, scenePreview: undefined }),
        scenePreview => show({ scenePreview, intent: undefined })
      )
      off.push(scenes.dispose)
    }
    if (kind === 'visual') visual = await createVisual({ ...input, signal, valid: live })
    if (kind in localOnlyActions) {
      const id = `assistant.review.${kind}`
      grant([kind], [id])
      off.push(
        registry.register({
          id,
          version: 1,
          description: localOnlyActions[kind as keyof typeof localOnlyActions],
          aliases: [kind],
          objectTypes: [kind],
          dependencies: [],
          risk: 'L1',
          recoverable: false,
          previewable: true,
          parameters: obj({}),
          resolve: () => success([kind]),
          async execute(_, r) {
            if (!live() || r.signal.aborted) return refuse('cancelled')
            show({ notice: kind })
            return success({ next: 'personal-review', section: kind })
          },
        })
      )
    }
    ensure(live(), 'cancelled')
  } catch (e) {
    dispose()
    throw e
  }
  return {
    id: context.taskId,
    kind,
    state,
    dispose,
    call,
    models,
    search,
    store,
    scenes,
    visual,
    signal,
    async result(call: CapabilityCall, value: unknown, r: ExecutionRequest) {
      ensure(live() && !r.signal.aborted && equal(context, r.context), 'cancelled')
      if (call.id === 'search.plan' && search) {
        const draft = unwrap(toSearchPlan(value as Parameters<typeof toSearchPlan>[0]))
        if (draft.changes.length) {
          ensure(!ws.plan(), 'conflict')
          await ws.patch(draft, r)
        } else show({ notice: 'unchanged' })
      }
      if (call.id === 'search.local') show({ nextOffset: (value as ProductState).nextOffset })
      if (call.id === 'skills.preview') show({ steps: (value as ProductState).steps })
    },
    async choose(page: string, row: string) {
      ensure(live() && search && !ws.plan() && (await input.verify()) && live(), 'conflict')
      const diff = unwrap(search.choose(page, row, context))
      grant([row], [])
      await ws.patch({ changes: [diff] }, request())
    },
  }
}
