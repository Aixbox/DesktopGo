import { invoke } from '@tauri-apps/api/core'
import { applyAiGroupsToLayout, buildAiIconInputs, type AiGroup } from '../../lib/aiOrganize'
import type { AiWebsiteAddition } from '@/lib/aiOrganizeSessions'
import { loadVisibleIcons } from '../../lib/iconLibrary'
import type { DesktopIcon, LaunchpadGridViewMode } from '../../types'
import {
  hydrateItems,
  readLayoutStrict,
  writePersistedLayout,
} from '../icon-grid/services/layoutStore'
import { writeAiOrganizeLayoutState } from './aiOrganizeLayout'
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
  action: 'list' | 'get' | 'preview' | 'validate' | 'apply' | 'restore' | 'snapshot' | 'commit'
  input: {
    cursor?: number
    limit?: number
    groups?: unknown
    planId?: string
    version?: string
    websites?: AiWebsiteAddition[]
  }
}

const plans = createPlanStore()

interface Environment {
  current: () => {
    launchpadGridViewMode: LaunchpadGridViewMode
    customNames: Record<string, string>
    icons: DesktopIcon[]
  }
  refresh: () => void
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
    const baseline = state.layout
    let items = applyAiGroupsToLayout(hydrateItems(icons, baseline?.items ?? null), groups)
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
    requireVersion((await readState(state.environment)).snapshot, state.snapshot.version)
    await writeAiOrganizeLayoutState({
      viewMode: state.snapshot.scope,
      items,
      baselineLayout: baseline,
      defaultScrollGroupName: state.environment.defaultScrollGroupName,
      dockKeys: placements.length ? dockKeys : state.snapshot.dock,
    })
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
  const websites = action === 'commit' ? (input.websites ?? []) : []
  const groups =
    websites.length && Array.isArray(input.groups) && !input.groups.length
      ? []
      : validateGroups(input.groups, snapshot.icons)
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
