import { invoke } from '@tauri-apps/api/core'
import { applyAiGroupsToLayout, buildAiIconInputs, type AiGroup } from '../../lib/aiOrganize'
import type { AiWebsiteAddition } from '@/lib/aiOrganizeSessions'
import { loadVisibleIcons } from '../../lib/iconLibrary'
import type { DesktopIcon, LaunchpadGridViewMode } from '../../types'
import {
  buildPersistedLayout,
  hydrateItems,
  readLayoutStrict,
  writePersistedLayout,
} from '../icon-grid/services/layoutStore'
import { prepareOrganizedLayout, writeAiOrganizeLayoutState } from './aiOrganizeLayout'
import { deriveWebsiteName, normalizeWebsiteUrl } from '../../lib/websiteIcon'
import type { PersistedLayout } from '../icon-grid/model'
import { createAiWebsiteIcon, findWebsiteIcon } from './aiWebsiteIconService'
import { placeAiWebsiteIcon } from './aiWebsitePlacement'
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
    | 'clearPreview'
    | 'commit'
  input: {
    cursor?: number
    limit?: number
    groups?: unknown
    planId?: string
    previewKey?: string
    version?: string
    websites?: AiWebsiteAddition[]
  }
}

const plans = createPlanStore()

export interface LaunchpadPreview {
  scope: LaunchpadGridViewMode
  layout: PersistedLayout
  icons: DesktopIcon[]
}

interface Environment {
  current: () => {
    launchpadGridViewMode: LaunchpadGridViewMode
    customNames: Record<string, string>
    icons: DesktopIcon[]
  }
  refresh: () => void
  showPreview: (preview: LaunchpadPreview) => void
  defaultScrollGroupName: (index: number) => string
}

async function readState(environment: Environment) {
  const { launchpadGridViewMode: scope, customNames, icons } = environment.current()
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
  return { snapshot, layout, items, icons, environment }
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

function buildPreview(state: State, groups: AiGroup[], websites: AiWebsiteAddition[]) {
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
  return { scope: prepared.scope, layout, icons }
}

async function commit(state: State, groups: AiGroup[], websites: AiWebsiteAddition[] = []) {
  const created: string[] = []
  const placements = []
  let icons = state.icons
  try {
    for (const addition of websites) {
      let icon = findWebsiteIcon(icons, addition.url)
      if (!icon) {
        const result = await createAiWebsiteIcon(addition)
        icons = await loadVisibleIcons(48)
        icon = findWebsiteIcon(icons, result.url)
        if (!icon) throw new Error('网页图标创建失败。')
        if (result.imported_count > 0) created.push(icon.id)
      }
      placements.push({ addition, icon })
    }
    requireVersion((await readState(state.environment)).snapshot, state.snapshot.version)
    await writeAiOrganizeLayoutState(organizeItems(state, groups, placements))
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
  if (action === 'snapshot') return snapshot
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
      await commit(state, plan.groups)
      plan.appliedVersion = (await readState(environment)).snapshot.version
    }
    environment.refresh()
    return { ok: true, action, planId: id }
  }
  requireVersion(snapshot, input.version)
  const websites = action === 'commit' || action === 'showPreview' ? (input.websites ?? []) : []
  const groups =
    websites.length && Array.isArray(input.groups) && !input.groups.length
      ? []
      : validateGroups(input.groups, snapshot.icons)
  if (action === 'showPreview') {
    environment.showPreview(buildPreview(state, groups, websites))
    return { ok: true }
  }
  if (action === 'commit') {
    await commit(state, groups, websites)
    environment.refresh()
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
