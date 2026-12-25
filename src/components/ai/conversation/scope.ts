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
import { layoutIndex, settingImpact, protectedTopic } from './impacts'
import { protectScope, type PreferenceImpact, type PreferencePolicy } from '../preferences/index'
import type { LaunchpadEntry } from '../preview/entry'
import { describeSetting, settingKeys } from '../settings/index'
import { publicValue } from '../runtime/privacy'
import { ensure } from '../plans/journal'
import type { ResourceChoice } from './resourceEntry'
import { widgetSchemas, pageId } from '../resources/widgets/index'
import { scenarioKeys } from '../scenarios/fields'
import { pinnedIds } from './inventory'

export type Choice =
  | (LaunchpadEntry & { libraryVersion?: string })
  | ResourceChoice
  | SettingsHint
  | { kind: 'all'; layoutMode: LaunchpadGridViewMode }
  | { kind: 'settings' | 'chat' }
export type Selection = {
  choice: Choice
  locked: boolean
  suggest: boolean
  web: boolean
  generation: number
  destinationId?: string
  related?: readonly SettingKey[]
  original?: boolean
  replaceDock?: boolean
  categories?: boolean
  product?: import('../product/task').ProductKind
  backup?: boolean
}
export type Inventory = {
  identity?: string
  icons: DesktopIcon[]
  layout: PersistedLayout | null
  mode: LaunchpadGridViewMode
}
export const isLayout = (
  choice: Choice
): choice is LaunchpadEntry | { kind: 'all'; layoutMode: LaunchpadGridViewMode } =>
  'layoutMode' in choice && choice.kind !== 'versions' && choice.kind !== 'resources'
export const callerId = 'desktopgo.assistant.v1'
export function settingsFor(choice: Choice, product?: Selection['product']): SettingKey[] {
  if (product === 'scenes')
    return [...scenarioKeys, 'showHiddenIconsEntry', 'launchpadGridViewMode']
  if (product === 'visual')
    return [
      'themeMode',
      'themeAccentColor',
      'launchpadLabelTone',
      'selectedForegroundTone',
      'autoExtractThemeColor',
      'launchpadBackgroundOverlay',
      'launchpadBackgroundImage',
      'launchpadBackgroundSource',
    ]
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
  const reserved = {
    ...reserveLayoutIds(
      choice.kind === 'all' ||
        (selection.product === 'skills' && choice.kind === 'selection' && mode === 'scroll')
        ? 24
        : 0
    ),
    reservedWidgetIds:
      choice.kind === 'all' ? Array.from({ length: 8 }, () => `widget:${crypto.randomUUID()}`) : [],
  }
  const settings = [
    ...settingsFor(choice, selection.product),
    ...(choice.kind === 'item' ? (selection.related ?? []) : []),
  ]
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
    ...(choice.kind === 'versions' ? [] : pinnedIds(layout)),
  ])
  const selectedIds = 'selectedIds' in choice ? [...choice.selectedIds] : []
  const explicitFolders = folders.filter(f => selectedIds.includes(`folder:${f.id}`))
  // Only the explicitly picked unit may move. Its members are part of the local
  // write set, not loose icons and never separate model-visible targets.
  for (const f of folders) {
    if (choice.kind === 'versions' || choice.kind === 'resources') continue
    const id = `folder:${f.id}`
    if (
      explicitFolders.includes(f) &&
      !protectedIds.has(id) &&
      !protectedIds.has(f.id) &&
      !f.children.some(child => protectedIds.has(child) || !ids.has(child))
    )
      continue
    protectedIds.add(id)
    f.children.forEach(child => protectedIds.add(child))
  }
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
      operations.push(...Object.keys(descriptions), ...Object.keys(widgetSchemas))
      reserved.reservedWidgetIds.forEach(id => allowed.add(id))
      layout?.items.forEach(i => {
        if (i.type === 'widget') allowed.add(`widget:${i.id}`)
      })
      if (mode === 'paged')
        for (
          let i = 1;
          i <= Math.ceil((layout?.slots?.length ?? 0) / (layout?.pageSize || 1)) + 1;
          i++
        )
          allowed.add(pageId(i))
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
      for (const folder of explicitFolders) folder.children.forEach(id => allowed.add(id))
      if (explicitFolders.length === 1 && selectedIds.length === 1) operations.push('folder.rename')
      if (mode === 'scroll') {
        const owners = groups.filter(g => selectedIds.some(id => g.itemIds.includes(id)))
        ensure(
          selectedIds.every(id => owners.filter(g => g.itemIds.includes(id)).length === 1),
          'missing'
        )
        if (containerId && choice.kind !== 'folder')
          ensure(
            owners.some(g => g.id === containerId),
            'conflict'
          )
        owners.forEach(g => allowed.add(g.id))
        if (selection.product === 'skills' && choice.kind === 'selection') {
          reserved.reservedGroupIds.forEach(id => allowed.add(id))
          operations.push('group.plan', 'group.create', 'group.move')
        }
        operations.push('group.query', 'layout.arrange')
        if (selection.destinationId) {
          const dest = groups.find(g => g.id === selection.destinationId)
          ensure(dest && !owners.includes(dest), 'conflict')
          allowed.add(dest.id)
          operations.push('group.move')
        }
      } else {
        ensure(
          selectedIds.every(id => layout?.slots?.includes(id)),
          'missing'
        )
        operations.push('layout.arrange')
      }
    }
    if (mode === 'paged' && !explicitFolders.length) {
      allowed.add(reserved.reservedFolderId)
      if (!operations.includes('folder.create')) operations.push('folder.create')
    }
    if (selection.web && !protectedTopic(policy, 'categories')) operations.push('web.lookup')
  }
  if (choice.kind === 'resources' || choice.kind === 'versions') {
    ensure(choice.layoutMode === sourceMode, 'conflict')
    selectedIds.forEach(id => allowed.add(id))
    if (choice.kind === 'resources')
      ensure(
        selectedIds.every(id => ids.has(id)),
        'missing'
      )
  }
  const allowedIds = [...allowed].filter(id => !protectedIds.has(id))
  const byId = layoutIndex(layout)
  const scope = protectScope(
    policy,
    { allowedIds, protectedIds: [...protectedIds], operations },
    allowedIds.map((id): PreferenceImpact => {
      const key = settings.find(k => k === id)
      if (key) return ids.has(id) || byId.has(id) ? { id, topics: [] } : settingImpact(key)
      if (choice.kind === 'resources') return { id, topics: ['icons'] }
      if (choice.kind === 'versions') return { id, topics: ['layout'] }
      if (reserved.reservedWidgetIds.includes(id)) return { id, topics: ['layout', 'widgets'] }
      if (reserved.reservedFolderId === id) return { id, topics: ['layout', 'folders', 'grouping'] }
      if (reserved.reservedGroupIds.includes(id))
        return { id, topics: ['layout', 'sidebar', 'grouping'] }
      const topics =
        byId.get(id) ?? new Set<import('../preferences/index').PreferenceTopic>(['layout'])
      if (ids.has(id)) topics.add('icons')
      return { id, topics: [...topics] }
    })
  )
  const context: OperationContext = {
    source: selection.product==='scenes'&&choice.kind==='settings'?'scene':'source' in choice ? choice.source : 'chat',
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
