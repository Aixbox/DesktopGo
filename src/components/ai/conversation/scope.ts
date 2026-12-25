import type { DesktopIcon, LaunchpadGridViewMode } from '../../../types'
import type { SettingsHint } from '../../settings/aiUsage/context'
import { normalizeScrollGroups } from '../../icon-grid/scroll/scrollGroupLayout'
import {
  checkScope,
  type OperationContext,
  type PersistedLayout,
  type SettingKey,
} from '../contracts/index'
import { descriptions, publicLabel, reserveLayoutIds } from '../groups/index'
import { protectScope, type PreferenceImpact, type PreferencePolicy } from '../preferences/index'
import type { LaunchpadEntry } from '../preview/entry'
import { describeSetting, settingKeys } from '../settings/index'
import { publicValue } from '../runtime/privacy'
import { ensure } from '../plans/journal'

export type Choice =
  | LaunchpadEntry
  | SettingsHint
  | { kind: 'all'; layoutMode: LaunchpadGridViewMode }
  | { kind: 'settings' | 'chat' }
export type Selection = {
  choice: Choice
  locked: boolean
  suggest: boolean
  web: boolean
  generation: number
}
export type Inventory = {
  icons: DesktopIcon[]
  layout: PersistedLayout | null
  mode: LaunchpadGridViewMode
}
export const isLayout = (
  choice: Choice
): choice is LaunchpadEntry | { kind: 'all'; layoutMode: LaunchpadGridViewMode } =>
  'layoutMode' in choice
export const callerId = 'desktopgo.assistant.v1'
export function impact(id: string, setting = false): PreferenceImpact {
  if (!setting) return { id, topics: ['layout', 'grouping', 'icons', 'folders', 'sidebar'] }
  const category = describeSetting(id as SettingKey).category
  return {
    id,
    topics: [
      'settings',
      ...(['theme', 'wallpaper'].includes(category) ? ['theme' as const] : []),
      ...(/dock/i.test(id) ? ['dock' as const] : []),
      ...(/icon/i.test(id) ? ['icons' as const] : []),
      ...(/grid/i.test(id) ? ['layout' as const, 'sidebar' as const] : []),
    ],
  }
}
export function settingsFor(choice: Choice): SettingKey[] {
  if (choice.kind === 'item') return settingKeys.filter(k => k === choice.key)
  if (choice.kind === 'category')
    return settingKeys.filter(k => describeSetting(k).category === choice.category)
  if (choice.kind === 'settings') return [...settingKeys]
  return choice.kind === 'all'
    ? ['launchpadGridViewMode', 'themeMode', 'iconSize', 'titleLineCount']
    : []
}
export function candidates({ layout, mode }: Inventory) {
  if (mode === 'scroll')
    return (layout?.scrollGroups ?? []).map(g => ({
      id: g.id,
      label: `${publicLabel(g.name)} · ${g.id}`,
    }))
  const count = Math.ceil((layout?.slots?.length ?? 0) / (layout?.pageSize || 1))
  return Array.from({ length: count }, (_, i) => ({ id: `page-${i}`, label: `#${i + 1}` }))
}
export function resolveScope(
  selection: Selection,
  inventory: Inventory,
  policy: PreferencePolicy,
  sourceMode: LaunchpadGridViewMode,
  sessionId: string,
  taskId: string,
  baseline: string
) {
  const { choice, locked, suggest, generation } = selection
  const { layout, icons, mode } = inventory
  const reserved = reserveLayoutIds(choice.kind === 'all' ? 24 : 0)
  const settings = settingsFor(choice)
  const groups = layout?.scrollGroups ?? []
  const folders = (layout?.items ?? []).filter(i => i.type === 'folder')
  const ids = new Set(icons.map(icon => icon.id))
  const protectedIds = new Set<string>([
    ...icons
      .filter(
        i =>
          i.hiddenEntry || i.item_type === 'special' || /[\\/]/.test(i.id) || !publicValue(i.id, [])
      )
      .map(i => i.id),
    ...(layout?.dockKeys ?? []).filter((id): id is string => !!id),
  ])
  // Existing folders are indivisible anchors unless the task has a dedicated folder adapter.
  for (const f of folders) {
    protectedIds.add(`folder:${f.id}`)
    f.children.forEach(id => protectedIds.add(id))
  }
  const selectedIds = 'selectedIds' in choice ? [...choice.selectedIds] : []
  const containerId = 'containerId' in choice ? choice.containerId : null
  const allowed = new Set<string>(settings)
  const operations = ['assistant.selection', 'assistant.ask']
  if (settings.length)
    operations.push('settings.query', 'settings.plan', 'settings.validate', 'settings.apply')
  if (isLayout(choice)) {
    ensure(choice.layoutMode === mode && (choice.kind === 'all' || mode === sourceMode), 'conflict')
    if (choice.kind === 'all') {
      ids.forEach(id => allowed.add(id))
      groups.forEach(g => allowed.add(g.id))
      if (mode === 'scroll' && !groups.length) {
        const [initial] = normalizeScrollGroups({
          groups: undefined,
          hasExplicitItems: false,
          outerItemIds: [],
          defaultName: i => `#${i + 1}`,
        })
        allowed.add(initial.id)
      }
      reserved.reservedGroupIds.forEach(id => allowed.add(id))
      allowed.add(reserved.reservedFolderId)
      operations.push(...Object.keys(descriptions))
    } else if (choice.kind === 'background' || choice.kind === 'group') {
      ensure(containerId && candidates(inventory).some(g => g.id === containerId), 'missing')
      const group = groups.find(g => g.id === containerId)
      if (group) {
        allowed.add(group.id)
        group.itemIds.forEach(id => allowed.add(id))
        operations.push('group.query', 'group.edit', 'group.sort', 'layout.arrange')
      } else {
        const size = layout?.pageSize ?? 0,
          start = Number(containerId.slice(5)) * size
        layout?.slots?.slice(start, start + size).forEach(id => {
          if (id) allowed.add(id)
        })
        operations.push('layout.arrange')
      }
    } else {
      ensure(
        selectedIds.length &&
          selectedIds.every(id => ids.has(id) || folders.some(f => `folder:${f.id}` === id)),
        'missing'
      )
      selectedIds.forEach(id => allowed.add(id))
      const owner = groups.find(
        g => g.id === containerId && selectedIds.every(id => g.itemIds.includes(id))
      )
      if (mode === 'scroll' && containerId && choice.kind !== 'folder') ensure(owner, 'conflict')
      if (owner) {
        allowed.add(owner.id)
        operations.push('layout.arrange')
      }
    }
    if (selection.web) operations.push('web.lookup')
  }
  const allowedIds = [...allowed].filter(id => !protectedIds.has(id))
  const scope = protectScope(
    policy,
    { allowedIds, protectedIds: [...protectedIds], operations },
    allowedIds.map(id =>
      impact(
        id,
        settings.some(k => k === id)
      )
    )
  )
  const context: OperationContext = {
    source: 'source' in choice ? choice.source : 'chat',
    mode: suggest ? 'suggest' : 'collaborate',
    taskId,
    sessionId,
    callerId,
    baseline,
    authorizationVersion: generation,
    layoutMode: sourceMode,
    selectedIds,
    locked,
    containerId,
    scope,
  }
  ensure(
    !selectedIds.length ||
      selectedIds.every(id => checkScope(scope, 'assistant.selection', [id]).ok),
    'protected'
  )
  return { context, reserved }
}
