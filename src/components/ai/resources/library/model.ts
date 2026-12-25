import type { DesktopIcon } from '../../../../types'
import type { CapabilityInfo, OperationContext, PersistedLayout } from '../../contracts'
import type { ActionDiff, LayoutPipeline } from '../../plans'
import { ensure } from '../../plans/journal'
import { initializeGroupLayout } from '../../groups/baseline'
import {
  adaptVersion,
  compareLayouts,
  iconIds,
  readVersion,
} from '../../../layout-library/versions'
import { listLayoutVersions, type LayoutVersionMeta } from '../../../layout-library/layoutLibrary'
import { readLayoutStrict } from '../../../icon-grid/services/layoutStore'

export const descriptions = {
  'library.list': '查询布局库和只读历史 / List saved layouts and read-only history',
  'library.compare': '比较两个布局版本或当前布局 / Compare versions or current layout',
  'library.preview': '预览布局适配 / Preview layout adaptation',
  'library.save': '命名保存当前布局 / Save the current layout',
  'library.copy': '复制布局版本 / Copy a version',
  'library.rename': '重命名自存布局 / Rename a saved layout',
  'library.apply': '预览并申请应用布局 / Request layout restore',
  'library.delete': '申请删除自存版本（不可撤销） / Request permanent deletion of a saved version',
} as const
export type Action = keyof typeof descriptions
export type Write = Exclude<Action, 'library.list' | 'library.compare' | 'library.preview'>
export const actions = Object.keys(descriptions) as Action[]
export function metadata(id: Action, execution = false): CapabilityInfo {
  const read = id === 'library.list' || id === 'library.compare'
  return {
    id,
    description: descriptions[id],
    aliases: descriptions[id].split(' / '),
    version: 1,
    objectTypes: ['layout-version', 'layout'],
    dependencies: id === 'library.list' ? [] : ['library.list'],
    risk: read ? 'L0' : !execution ? 'L1' : id === 'library.delete' ? 'L4' : 'L2',
    previewable: !read,
    recoverable: !read && id !== 'library.delete',
  }
}
export const libraryCoverage = actions.map(
  id =>
    ({
      key: id,
      entry: `布局库 · ${descriptions[id].split(' / ')[0]}`,
      capabilities: [id],
      desktopGoCli: [id],
      authorization: {
        risk: metadata(id).risk,
        handling: metadata(id).risk === 'L0' ? 'read' : 'preview-only',
      },
      priority: 'P1',
      gap: null,
      tests: ['LIB-01', 'AI-01', `library.test.js:${id}`],
    }) as const
)

export interface LibrarySnapshot {
  baseline: string
  mode: OperationContext['layoutMode']
  current: PersistedLayout | null
  versions: LayoutVersionMeta[]
  icons: DesktopIcon[]
  layouts: Map<string, PersistedLayout>
  selectedRevision?: number
}
export async function loadLibrarySnapshot(
  context: OperationContext,
  icons: DesktopIcon[],
  selectedRevision?: number
): Promise<LibrarySnapshot> {
  const mode = context.layoutMode
  const [current, versions] = await Promise.all([readLayoutStrict(mode), listLayoutVersions(mode)])
  const layouts = new Map<string, PersistedLayout>()
  const allowed = versions.filter(
    v =>
      context.scope.allowedIds.includes(v.id) &&
      !context.scope.protectedIds.includes(v.id) &&
      (!context.locked || context.source !== 'library' || context.selectedIds.includes(v.id))
  )
  for (const v of allowed) {
    try {
      layouts.set(v.id, (await readVersion(mode, v)).layout)
    } catch {
      /* Broken snapshots stay visible but cannot be applied. */
    }
  }
  return {
    mode,
    baseline: context.baseline,
    current,
    versions: allowed,
    icons: [...icons],
    selectedRevision,
    layouts,
  }
}
export type SnapshotReader = (context: OperationContext) => LibrarySnapshot | null
export function snapshot(read: SnapshotReader, context: OperationContext) {
  const state = read(context)
  ensure(
    state && state.baseline === context.baseline && state.mode === context.layoutMode,
    'conflict'
  )
  if (context.source === 'library') {
    const selected = state.versions.find(v => v.id === context.selectedIds[0])
    ensure(
      selected &&
        selected.revision === state.selectedRevision &&
        context.containerId === `library:${state.mode}`,
      'conflict'
    )
  }
  return state
}
export function checkLockedSelection(context: OperationContext, versionId?: string) {
  if (context.locked && context.source === 'library')
    ensure(versionId && context.selectedIds.includes(versionId), 'protected')
}
export const safeLabel = (name: string | null) =>
  !!name &&
  name.length <= 40 &&
  name === name.trim() &&
  !/[\\/\p{Cc}\p{Cf}]|(?:bearer\s|sk-[\w-]{12,}|password|token|secret|apiKey)/iu.test(name)
export function layoutTargets(layout: PersistedLayout | null) {
  return [
    ...iconIds(layout),
    ...(layout?.items.flatMap(i => (i.type === 'icon' ? [] : [`${i.type}:${i.id}`])) ?? []),
    ...(layout?.scrollGroups?.map(g => g.id) ?? []),
  ]
}
export function diffId(revision: number) {
  return `library:${revision}:${crypto.randomUUID()}`
}
export function revisionOf(diff: ActionDiff) {
  const match = /^library:(\d+):[a-f0-9-]{36}$/.exec(diff.id)
  ensure(match)
  return Number(match[1])
}
export function buildLibraryPipeline(
  read: SnapshotReader,
  measure: LayoutPipeline['measure']
): LayoutPipeline {
  return {
    measure,
    async build({ context, selected, measurement, settings, ref, previous }) {
      const state = snapshot(read, context)
      const mode = state.mode
      const [action] = selected
      ensure(
        selected.length === 1 && action.capabilityId === 'library.apply' && !settings.diffs.length,
        'conflict'
      )
      const version = state.versions.find(v => v.id === action.targetIds[1])
      ensure(version && version.revision === revisionOf(action), 'conflict')
      const { layout } = await readVersion(mode, version)
      const { draft } = adaptVersion(
        layout,
        state.icons.map(i => i.id)
      )
      const result = initializeGroupLayout(
        { ...ref, settings, measurement, mode, layoutRevision: draft.revision ?? 0 },
        { paged: null, scroll: null, [mode]: draft },
        state.icons,
        i => `Group ${i + 1}`
      )
      ensure(result.ok, 'conflict')
      const original = state.current
      const edited = previous?.edits.length ? previous : null
      if (edited)
        ensure(
          JSON.stringify(edited.original) === JSON.stringify(original) &&
            JSON.stringify(edited.measurement) === JSON.stringify(measurement),
          'conflict'
        )
      const target = edited?.draft ?? result.value.preview.draft
      const ids = new Set([...layoutTargets(original), ...layoutTargets(target)])
      ensure(
        [...ids].every(id => action.targetIds.includes(id)),
        'protected'
      )
      return {
        mode,
        original,
        draft: target,
        actions: [
          {
            ...action,
            after: JSON.stringify({
              ...JSON.parse(action.after),
              ...compareLayouts(original, target),
              reflow: compareLayouts(layout, target).reflow,
              savedColumns: layout.columns,
              savedCapacity: layout.pageSize,
              columns: target.columns,
              capacity: target.pageSize,
            }),
          },
        ],
      }
    },
  }
}
