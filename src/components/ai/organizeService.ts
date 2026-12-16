import { invoke } from '@tauri-apps/api/core'
import { applyAiGroupsToLayout, buildAiIconInputs, type AiGroup } from '../../lib/aiOrganize'
import type { AiWebsiteAddition } from '@/lib/aiOrganizeSessions'
import { loadVisibleIcons } from '../../lib/iconLibrary'
import type { DesktopIcon, LaunchpadGridViewMode } from '../../types'
import {
  buildPersistedLayout,
  hydrateItems,
  readLayoutStrict,
  serializeItems,
  writePersistedLayout,
} from '../icon-grid/services/layoutStore'
import { prepareOrganizedLayout, writeAiOrganizeLayoutState } from './aiOrganizeLayout'
import { deriveWebsiteName, normalizeWebsiteUrl } from '../../lib/websiteIcon'
import type { PersistedLayout } from '../icon-grid/model'
import { createAiWebsiteIcon, findWebsiteIcon } from './aiWebsiteIconService'
import { placeAiWebsiteIcon } from './aiWebsitePlacement'
import { replacePreviewWebsiteKeys } from './previewWebsiteKeys'
import { checkDraft } from './draftLayout'
import {
  createPlanStore,
  listIcons,
  requireVersion,
  validateGroups,
  type OrganizeSnapshot,
} from './organizePlan'

export interface LayoutRequest {
  id: string
  action:
    | 'list'
    | 'get'
    | 'preview'
    | 'validate'
    | 'apply'
    | 'restore'
    | 'snapshot'
    | 'showPreview'
    | 'previewStatus'
    | 'clearPreview'
    | 'commit'
  input: {
    cursor?: number
    limit?: number
    groups?: unknown
    planId?: string
    previewKey?: string
    previewId?: string
    snapshotId?: string
    planNumber?: number
    sourcePreview?: { id: string; revision: number }
    layout?: PersistedLayout
    version?: string
    websites?: AiWebsiteAddition[]
  }
}

const plans = createPlanStore()

export interface LaunchpadPreview {
  previewRevision?: number
  version: string
  websites: AiWebsiteAddition[]
  scope: LaunchpadGridViewMode
  layout: PersistedLayout
  icons: DesktopIcon[]
}

interface Environment {
  current: () => {
    launchpadGridViewMode: LaunchpadGridViewMode
    dockEnabled?: boolean
    customNames: Record<string, string>
    icons: DesktopIcon[]
  }
  refresh: () => void
  showPreview: (preview: LaunchpadPreview) => void
  currentPreview: (id: string) => LaunchpadPreview
  defaultScrollGroupName: (index: number) => string
}

async function readState(environment: Environment) {
  const { launchpadGridViewMode: scope, customNames, icons, dockEnabled } = environment.current()
  const layout = await readLayoutStrict(scope)
  const items = hydrateItems(icons, layout?.items ?? null)
  const folders = new Map<string, string>()
  for (const item of items) {
    if (item.kind === 'folder') {
      for (const child of item.children) folders.set(child.key, item.name)
    }
  }
  const inputs = buildAiIconInputs(icons, customNames).map(icon => ({
    ...icon,
    folder: folders.get(icon.key),
  }))
  const data = new TextEncoder().encode(
    JSON.stringify([
      scope,
      inputs,
      layout?.items,
      layout?.dockKeys,
      layout?.hotseatEntries,
      layout?.folderProfileId,
      scope === 'paged' ? layout?.slots : layout?.scrollGroups,
    ])
  )
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  const version = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
  const snapshot: OrganizeSnapshot = { scope, version, icons: inputs, dock: layout?.dockKeys ?? [] }
  return { snapshot, layout, items, icons, environment, dockEnabled }
}

type State = Awaited<ReturnType<typeof readState>>

interface WebsitePlacement {
  addition: AiWebsiteAddition
  icon: DesktopIcon
}

function organizeItems(state: State, groups: AiGroup[], placements: WebsitePlacement[]) {
  let items = applyAiGroupsToLayout(state.items, groups)
  let dockKeys = state.snapshot.dock.filter((key): key is string => key !== null)
  for (const { addition, icon } of placements) {
    const placed = placeAiWebsiteIcon(
      items,
      dockKeys,
      { kind: 'icon', key: icon.id, icon },
      addition
    )
    items = placed.items
    dockKeys = placed.dockKeys
  }
  return {
    viewMode: state.snapshot.scope,
    items,
    baselineLayout: state.layout,
    defaultScrollGroupName: state.environment.defaultScrollGroupName,
    dockKeys: placements.length ? dockKeys : state.snapshot.dock,
  }
}

function buildPreview(
  state: State,
  groups: AiGroup[],
  websites: AiWebsiteAddition[],
  edited?: PersistedLayout
) {
  const icons = [...state.icons]
  const placements = websites.map(addition => {
    const url = normalizeWebsiteUrl(addition.url)
    if (!url) throw new Error(`网页地址无效：${addition.url}`)
    let icon = findWebsiteIcon(icons, url)
    if (!icon) {
      icon = {
        id: `preview-website-${icons.length}`,
        name: addition.display_name.trim() || deriveWebsiteName(url),
        path: url,
        target_path: url,
        icon_base64: '',
        item_type: 'website',
        origin: 'new',
      }
      icons.push(icon)
    }
    return { icon, addition }
  })
  if (edited) {
    checkDraft(
      edited,
      icons.map(icon => icon.id)
    )
    return {
      scope: state.snapshot.scope,
      layout: edited,
      icons,
      version: state.snapshot.version,
      websites,
    }
  }
  const prepared = prepareOrganizedLayout(organizeItems(state, groups, placements))
  const layout = buildPersistedLayout(
    prepared.items,
    prepared.slots,
    prepared.dock,
    prepared.pageSize,
    prepared.columns,
    prepared.geometryKey,
    prepared.scrollGroups,
    state.layout?.folderProfileId,
    prepared.hotseat
  )
  if (prepared.scrollGroups) layout.scrollGroupItemsExplicit = true
  return { scope: prepared.scope, layout, icons, version: state.snapshot.version, websites }
}

async function commitPreview(state: State, id: string) {
  const preview = state.environment.currentPreview(id)
  requireVersion(state.snapshot, preview.version)
  const created: string[] = []
  const replacements = new Map<string, string>()
  let icons = state.icons
  try {
    for (const addition of preview.websites) {
      let icon = findWebsiteIcon(icons, addition.url)
      if (!icon) {
        const result = await createAiWebsiteIcon(addition)
        icons = await loadVisibleIcons(48)
        icon = findWebsiteIcon(icons, result.url)
        if (!icon) throw new Error('网页图标创建失败。')
        if (result.imported_count > 0) created.push(icon.id)
      }
      const temporary = findWebsiteIcon(preview.icons, addition.url)
      if (!temporary) throw new Error('网页图标创建失败。')
      if (temporary.id !== icon.id) replacements.set(temporary.id, icon.id)
    }
    requireVersion((await readState(state.environment)).snapshot, state.snapshot.version)
    const edited = state.environment.currentPreview(id)
    const layout = replacePreviewWebsiteKeys(edited.layout, replacements)
    await writePersistedLayout(layout, preview.scope, state.layout?.revision ?? 0, true)
    return layout
  } catch (error) {
    if (created.length) await invoke('delete_icons', { targets: created.map(id => ({ id })) })
    throw error
  }
}

export async function organize({ action, input }: LayoutRequest, environment: Environment) {
  if (!input || typeof input !== 'object') throw new Error('Expected a JSON object')
  const state = await readState(environment)
  const { snapshot, layout } = state
  if (action === 'list') return listIcons(snapshot, input.cursor, input.limit)
  if (action === 'snapshot') {
    const live = input.previewId ? environment.currentPreview(input.previewId) : null
    if (live) requireVersion(snapshot, live.version)
    const icons = live?.icons ?? state.icons
    const websiteKeys = Object.fromEntries(
      icons
        .filter(icon => icon.item_type === 'website')
        .map(icon => [normalizeWebsiteUrl(icon.target_path), icon.id])
    )
    const draft = live?.layout ?? {
      ...layout,
      items: serializeItems(state.items),
      slots: layout?.slots ?? [],
      dockKeys: snapshot.dock,
      placements: undefined,
      checksum: undefined,
    }
    return {
      ...snapshot,
      previewId: input.previewId,
      dockEnabled: state.dockEnabled,
      previewRevision: live?.previewRevision,
      layout: draft,
      websiteKeys,
      websites: live?.websites,
      icons: live ? buildAiIconInputs(icons, environment.current().customNames) : snapshot.icons,
    }
  }
  if (action === 'get') {
    return {
      ...snapshot,
      folders: state.items
        .filter(item => item.kind === 'folder')
        .map(item => ({
          id: item.id,
          name: item.name,
          size: item.size,
          keys: item.children.map(child => child.key),
        })),
      slots: layout?.slots,
      grids: layout?.scrollGroups,
    }
  }
  if (action === 'apply' || action === 'restore') {
    const id = input.planId ?? ''
    const plan = plans.resolve(id, snapshot, action === 'restore')
    if (action === 'restore') {
      await writePersistedLayout(plan.baseline, snapshot.scope, layout?.revision ?? 0)
      plans.remove(id)
    } else {
      await writeAiOrganizeLayoutState(organizeItems(state, plan.groups, []))
      plan.appliedVersion = (await readState(environment)).snapshot.version
    }
    environment.refresh()
    return { ok: true, action, planId: id }
  }
  requireVersion(snapshot, input.version)
  if (action === 'commit') {
    if (!input.previewId) throw new Error('预览已取消。')
    const applied = await commitPreview(state, input.previewId)
    const originalFolders = new Map(
      state.items.filter(item => item.kind === 'folder').map(item => [item.id, item])
    )
    const groups = applied.items.flatMap(item => {
      if (item.type !== 'folder') return []
      const original = originalFolders.get(item.id)
      if (
        original?.name === item.name &&
        original.size === item.size &&
        original.children.length === item.children.length &&
        original.children.every((child, index) => child.key === item.children[index])
      )
        return []
      return [{ folder_name: item.name, folder_size: item.size, icon_keys: item.children }]
    })
    environment.refresh()
    return { ok: true, groups, layout: applied }
  }
  const websites = action === 'showPreview' ? (input.websites ?? []) : []
  if (action === 'showPreview' && input.layout) {
    environment.showPreview(buildPreview(state, [], websites, input.layout))
    return { ok: true }
  }
  const groups =
    websites.length && Array.isArray(input.groups) && !input.groups.length
      ? []
      : validateGroups(input.groups, snapshot.icons)
  if (action === 'showPreview') {
    environment.showPreview(buildPreview(state, groups, websites))
    return { ok: true }
  }
  if (action !== 'preview' && action !== 'validate') throw new Error('Unsupported action')
  const planId = action === 'preview' ? plans.preview(snapshot, groups, layout) : undefined
  const names = new Map(snapshot.icons.map(icon => [icon.key, icon.name]))
  return {
    ok: true,
    planId,
    scope: snapshot.scope,
    groups: groups.map(group => ({ ...group, names: group.icon_keys.map(key => names.get(key)) })),
  }
}
