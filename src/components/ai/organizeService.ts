import { applyAiGroupsToLayout, buildAiIconInputs, type AiGroup } from '../../lib/aiOrganize'
import { cliPlan } from './plans/cli'
import { safeLabel, visible } from './cli/public'
import { ensure } from './plans/journal'
import type { CliLease } from './plans/legacy'
import type { AiWebsiteAddition } from '@/lib/aiOrganizeSessions'
import type { DesktopIcon, LaunchpadGridViewMode } from '../../types'
import {
  buildPersistedLayout,
  hydrateItems,
  readLayoutStrict,
  serializeItems,
} from '../icon-grid/services/layoutStore'
import { prepareOrganizedLayout } from './aiOrganizeLayout'
import { adoptLayout, executeLayout, message } from './plans/legacy'
import { equal } from './plans/layout'
import { confirmed, confirmationLifetime } from './plans/confirmation'
import { normalizeWebsiteUrl } from '../../lib/websiteIcon'
import type { PersistedLayout } from '../icon-grid/model'
import {
  findWebsiteIcon,
  normalizeAddition,
  websiteBaseline,
  websiteBatch,
  websiteConflict,
} from './aiWebsiteIconService'
import { placeAiWebsiteIcon } from './aiWebsitePlacement'
import { replacePreviewWebsiteKeys } from './previewWebsiteKeys'
import { checkDraft } from './draftLayout'
import { listIcons, requireVersion, validateGroups, type OrganizeSnapshot } from './organizePlan'

export interface LayoutRequest {
  id: string
  action:
    | 'list'
    | 'get'
    | 'preview'
    | 'validate'
    | 'apply'
    | 'restore'
    | 'result'
    | 'revoke'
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

export interface LaunchpadPreview {
  sessionId?: string
  snapshotId?: string
  previewRevision?: number
  version: string
  websites: AiWebsiteAddition[]
  scope: LaunchpadGridViewMode
  layout: PersistedLayout
  icons: DesktopIcon[]
}

export interface Environment {
  lease?: CliLease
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

// Compared locally or folded into the opaque version, never sent as raw paths.
const objectIdentity = (icon: DesktopIcon) => [icon.id, icon.path, icon.target_path, icon.item_type]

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
      dockEnabled,
      icons.map(objectIdentity),
      layout?.revision,
      layout?.geometryKey,
      layout?.columns,
      layout?.pageSize,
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
  // The legacy grouping helper generates fresh IDs. Reuse an identical folder
  // so repeating a CLI preview cannot manufacture a difference from UUIDs alone.
  const previousFolders = new Map(
    state.items.flatMap(item =>
      item.kind === 'folder' ? [[JSON.stringify(item.children.map(c => c.key)), item] as const] : []
    )
  )
  let items = applyAiGroupsToLayout(state.items, groups).map(item => {
    if (item.kind !== 'folder') return item
    const previous = previousFolders.get(JSON.stringify(item.children.map(c => c.key)))
    return previous && previous.name === item.name && previous.size === item.size ? previous : item
  })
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
  const unique = new Map<string, AiWebsiteAddition>()
  for (const site of websites) {
    const addition = normalizeAddition(site)
    if (!unique.has(addition.url)) unique.set(addition.url, addition)
  }
  websites = [...unique.values()]
  const placements = websites.map(addition => {
    const url = addition.url
    let icon = findWebsiteIcon(icons, url)
    if (!icon) {
      icon = {
        id: `preview-website-${icons.length}`,
        name: addition.display_name,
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

// The existing bridge routes chat commits to main. Reserve an in-flight
// preview only in memory: this must never hold a journal lock across a dialog.
const committing = new Set<string>()
async function commitPreview(state: State, id: string) {
  if (committing.has(id)) throw new Error(message('已取消应用。'))
  committing.add(id)
  try {
    return await commitVisiblePreview(state, id)
  } finally {
    committing.delete(id)
  }
}

async function commitVisiblePreview(state: State, id: string) {
  const preview = structuredClone(state.environment.currentPreview(id))
  const historyId = preview.sessionId ?? preview.snapshotId
  requireVersion(state.snapshot, preview.version)
  if (preview.scope !== state.snapshot.scope)
    throw new Error(message('布局或图标已变更，请重新获取图标并预览。'))
  const visible = () => {
    const current = state.environment.currentPreview(id)
    if (
      current.version !== preview.version ||
      current.scope !== preview.scope ||
      current.sessionId !== preview.sessionId ||
      current.snapshotId !== preview.snapshotId ||
      current.previewRevision !== preview.previewRevision ||
      !equal(current.layout, preview.layout) ||
      !equal(current.websites, preview.websites) ||
      !equal(current.icons.map(objectIdentity), preview.icons.map(objectIdentity))
    )
      throw new Error(message('布局或图标已变更，请重新获取图标并预览。'))
    return current.layout
  }
  if (!preview.websites.length) {
    const ref = await adoptLayout(state.snapshot, state.layout, preview.layout, 'chat', historyId)
    if (!ref) return { layout: preview.layout, planRef: undefined }
    await executeLayout(
      ref,
      'chat',
      false,
      async () => (await readState(state.environment)).snapshot,
      visible
    )
    return { layout: preview.layout, planRef: ref }
  }
  // Website creation is a separate L3 action, never implied by layout approval.
  const websites = preview.websites.map(normalizeAddition)
  const urls = websites.map((site, index) => `${index + 1}. ${site.display_name} — ${site.url}`)
  const deadline = Date.now() + confirmationLifetime
  const batch = websiteBatch(await websiteBaseline(), state.icons)
  if (
    !(await confirmed(
      `${message('允许向两种模式共享的图标库添加以下网站？撤销布局不会删除网站。')}\n${urls.join('\n')}`,
      deadline
    ))
  )
    throw new Error(message('已取消应用。'))
  async function revalidate() {
    await batch.current()
    const current = await readState(state.environment)
    requireVersion(current.snapshot, state.snapshot.version)
    if (!equal(current.layout, state.layout))
      throw new Error(message('布局或图标已变更，请重新获取图标并预览。'))
    visible()
    if (Date.now() >= deadline) throw new Error(message('已取消应用。'))
  }
  const replacements = new Map<string, string>()
  const icons = [...state.icons]
  try {
    for (const [index, addition] of websites.entries()) {
      const temporary = findWebsiteIcon(preview.icons, addition.url)
      if (!temporary) throw websiteConflict()
      await revalidate()
      let icon = findWebsiteIcon(icons, addition.url)
      if (!icon) {
        icon = await batch.create(addition, index + 1)
        icons.push(icon)
      }
      if (temporary.id !== icon.id) replacements.set(temporary.id, icon.id)
    }
    await revalidate()
    const layout = replacePreviewWebsiteKeys(visible(), replacements)
    // The icon store refresh happens after commit. Include only the newly resolved
    // website handles; no URLs are copied into the durable plan journal.
    const snapshot = async () => {
      await batch.current()
      const live = (await readState(state.environment)).snapshot
      const added = icons.filter(
        icon =>
          [...replacements.values()].includes(icon.id) && !live.icons.some(i => i.key === icon.id)
      )
      return { ...live, icons: [...live.icons, ...buildAiIconInputs(added, {})] }
    }
    const current = await snapshot()
    requireVersion(current, state.snapshot.version)
    const ref = await adoptLayout(current, state.layout, layout, 'chat', historyId)
    if (!ref) return { layout, planRef: undefined }
    await executeLayout(ref, 'chat', false, snapshot, () =>
      replacePreviewWebsiteKeys(visible(), replacements)
    )
    return { layout, planRef: ref }
  } catch (error) {
    await batch.rollback()
    throw error
  }
}

export async function organize({ action, input }: LayoutRequest, environment: Environment) {
  if (!input || typeof input !== 'object') throw new Error('Expected a JSON object')
  if (action === 'result' || action === 'revoke') return cliPlan(action, input.planId ?? '',environment.lease?.callerId)
  const state = await readState(environment)
  const { snapshot, layout } = state
  const publicIcons = snapshot.icons.filter((icon,index) => visible(state.icons[index]) && safeLabel(icon.key)===icon.key).map(({key,name,item_type})=>({key,name:safeLabel(name),item_type:safeLabel(item_type)}))
  if (action === 'list') {
    const page = listIcons({...snapshot,icons:publicIcons.map(i=>({...i,target_leaf:''}))}, input.cursor, input.limit)
    return {...page,icons:page.icons.map(({key,name,item_type})=>({key,name,item_type}))}
  }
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
    const allowed = new Set(publicIcons.map(i=>i.key))
    const folders = state.items.filter(item => item.kind === 'folder').filter(item=>safeLabel(item.id)===item.id && item.children.every(c=>allowed.has(c.key))).map(item=>({id:item.id,name:safeLabel(item.name),size:item.size,keys:item.children.map(c=>c.key)}))
    folders.forEach(f=>allowed.add(`folder:${f.id}`))
    const project = (id:string|null)=>id && allowed.has(id) ? id : null
    return { version: snapshot.version, scope: snapshot.scope, icons: publicIcons, folders, dock: snapshot.dock.map(project), slots: layout?.slots?.map(project), grids: layout?.scrollGroups?.filter(g => safeLabel(g.id) === g.id).map(g => ({ id: g.id, name: safeLabel(g.name), itemIds: g.itemIds.filter(id => allowed.has(id)) })) }
  }
  if (action === 'apply' || action === 'restore') {
    const id = input.planId ?? ''
    await executeLayout(
      { planId: id, revision: 1 },
      'cli',
      action === 'restore',
      async () => (await readState(environment)).snapshot,
      undefined, environment.lease
    )
    environment.refresh()
    return { ok: true, action, planId: id }
  }
  requireVersion(snapshot, input.version)
  if (action === 'commit') {
    if (!input.previewId) throw new Error('预览已取消。')
    if (
      input.sourcePreview &&
      (input.sourcePreview.id !== input.previewId ||
        input.sourcePreview.revision !==
          (environment.currentPreview(input.previewId).previewRevision ?? 0))
    )
      throw new Error(message('布局或图标已变更，请重新获取图标并预览。'))
    const { layout: applied, planRef } = await commitPreview(state, input.previewId)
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
    if (planRef) environment.refresh()
    return { ok: true, groups, layout: applied, planRef, ...(!planRef ? { unchanged: true } : {}) }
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
  const publicKeys = new Set(publicIcons.map(icon => icon.key))
  ensure(
    groups.every(
      group =>
        safeLabel(group.folder_name) === group.folder_name &&
        group.icon_keys.every(key => publicKeys.has(key))
    ),
    'protected'
  )
  const planId =
    action === 'preview'
      ? (await adoptLayout(snapshot, layout, buildPreview(state, groups, []).layout, 'cli',undefined,environment.lease))?.planId
      : undefined
  const names = new Map(publicIcons.map(icon => [icon.key, icon.name]))
  return {
    ok: true,
    planId,
    ...(action === 'preview' && !planId ? { unchanged: true } : {}),
    scope: snapshot.scope,
    groups: groups.map(group => ({ ...group, names: group.icon_keys.map(key => names.get(key)) })),
  }
}
