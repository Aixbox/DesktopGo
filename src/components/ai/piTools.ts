import { assertPublicSnapshot, publicValue, snapshotIds } from './runtime/privacy'
import { checkAccess, legacyInfo, type PiBinding } from './runtime/catalog'
import type { AgentTool, AgentToolParams } from '@earendil-works/pi-agent-core'
import { arr, compile, int, obj, oneOf, opt, str, type Schema } from '@earendil-works/pi-schema'
import type { AiWebsiteAddition } from '../../lib/aiOrganizeSessions'
import { normalizeWebsiteUrl } from '../../lib/websiteIcon'
import type { PersistedLayout } from '../icon-grid/model'
import { getDockItemKeys } from '../icon-grid/domain/dock'
import { areSlotsEqual } from '../icon-grid/domain/slots'
import { listIcons, type OrganizeSnapshot } from './organizePlan'
import { createGridReferences, layoutSummary, placementFeedback } from './agentGrid'
import { categoryKey, isPlaceholderName, validateCategoryRename } from './draftFolders'
import {
  changeLayout,
  checkDraft,
  draftGroups,
  initialLayout,
  type DraftChange,
  type LayoutDraft,
} from './draftLayout'

const paging = { cursor: opt(int()), limit: opt(int()) }
const size = oneOf(['1x1', '1x2', '2x1', '2x2'])
const folderFields = { folder_name: str(), icon_keys: arr(str()), folder_size: opt(size) }
const groupParameters = obj({
  groups: arr(obj(folderFields)),
  mode: opt(oneOf(['append', 'replace'])),
})
const websiteParameters = obj({
  url: str(),
  display_name: opt(str()),
  placement: opt(oneOf(['grid', 'folder', 'dock'])),
  folder_name: opt(str()),
})
const move = { icon_keys: arr(str()), position: opt(int()) }
const arrangeParameters = obj({
  priority: opt(arr(str())),
  style: opt(oneOf(['zones', 'folders_only', 'balanced'])),
})

function tool<T extends object>(
  name: string,
  label: string,
  description: string,
  parameters: T,
  execute: (args: AgentToolParams<T>) => Promise<object>
): AgentTool<T> {
  return {
    name,
    label,
    description,
    parameters,
    async execute(_id, args) {
      const details = await execute(args)
      return { content: [{ type: 'text' as const, text: JSON.stringify(details) }], details }
    },
  }
}

function locations(snapshot: OrganizeSnapshot) {
  const layout = initialLayout(snapshot)
  const places = new Map<
    string,
    {
      page?: number
      position: number
      dock?: boolean
      folder?: string
      folderId?: string
      rank?: number
    }
  >()
  if (snapshot.scope === 'scroll')
    layout.scrollGroups?.forEach((grid, i) =>
      grid.itemIds.forEach((id, j) => places.set(id, { page: i + 1, position: j + 1 }))
    )
  else
    layout.slots?.forEach((id, i) => {
      if (id && layout.pageSize)
        places.set(id, {
          page: Math.floor(i / layout.pageSize) + 1,
          position: (i % layout.pageSize) + 1,
        })
    })
  layout.dockKeys.forEach((key, i) => {
    if (key) places.set(key, { dock: true, position: i + 1 })
  })
  for (const item of layout.items) {
    if (item.type !== 'folder') continue
    const folderId = `folder:${item.id}`
    const location = places.get(folderId)
    item.children.forEach((key, index) =>
      places.set(key, { position: 1, ...location, folder: item.name, folderId, rank: index + 1 })
    )
  }
  return places
}

function readIcons(
  snapshot: OrganizeSnapshot,
  args: { cursor?: number; limit?: number; query?: string },
  pageLimit: number
) {
  const places = locations(snapshot)
  const query = args.query?.trim()
  const needle = query?.toLocaleLowerCase()
  const folderId = query?.startsWith('folder:') ? query : undefined
  const icons = snapshot.icons.flatMap((icon, index) => {
    const place = places.get(icon.key)
    if (folderId) {
      if (place?.folderId !== folderId) return []
    } else if (
      needle &&
      ![icon.name, icon.category, place?.folder, icon.target_leaf].some(text =>
        text?.toLocaleLowerCase().includes(needle)
      )
    )
      return []
    return [
      {
        key: `i${index + 1}`,
        name: icon.name.slice(0, 120),
        type: icon.item_type,
        category: icon.category?.slice(0, 60),
        ...place,
      },
    ]
  })
  const cursor = args.cursor ?? 0
  const limit = Math.min(args.limit ?? 100, pageLimit)
  listIcons(snapshot, cursor, limit)
  const rows = icons.slice(cursor, cursor + limit)
  const next = cursor + rows.length
  return {
    scope: snapshot.scope,
    icons: rows,
    total: icons.length,
    nextCursor: next < icons.length ? next : null,
  }
}

function resolveKeys(snapshot: OrganizeSnapshot, keys: string[]) {
  return keys.map(key => {
    const index = /^i[1-9]\d*$/.test(key) ? Number(key.slice(1)) - 1 : -1
    const actual =
      index >= 0 ? snapshot.icons[index]?.key : snapshot.icons.find(icon => icon.key === key)?.key
    if (!actual) throw new Error(`Unknown icon: ${key}`)
    return actual
  })
}

function ungroupedOnGrid(layout: PersistedLayout) {
  const pinned = new Set(layout.dockKeys)
  return layout.items.filter(item => item.type === 'icon' && !pinned.has(item.key)).length
}

// Bulk edits can also affect a pinned folder indirectly by reusing its name
// or taking one of its children. Check the proposed layout before saving it.
function checkDock(before: PersistedLayout, after: PersistedLayout) {
  const pinned = getDockItemKeys(before.dockKeys)
  const message = 'Keep the Dock intact. Exclude dock:true icons and folders from grouping.'
  if (!areSlotsEqual(pinned, getDockItemKeys(after.dockKeys))) throw new Error(message)
  for (const item of before.items) {
    if (item.type !== 'folder' || !pinned.includes('folder:' + item.id)) continue
    const next = after.items.find(entry => entry.type === 'folder' && entry.id === item.id)
    if (next?.type !== 'folder' || !areSlotsEqual(item.children, next.children))
      throw new Error(message)
  }
}

function websiteAddition(
  args: AgentToolParams<typeof websiteParameters>,
  websites: AiWebsiteAddition[]
): AiWebsiteAddition {
  const url = normalizeWebsiteUrl(args.url)
  if (!url || new URL(url).username || new URL(url).password) throw new Error('Invalid website URL')
  if (args.placement === 'folder' && !args.folder_name?.trim())
    throw new Error('Missing folder_name')
  if (websites.some(item => item.url === url)) throw new Error('Duplicate website')
  return {
    url,
    display_name: args.display_name?.trim() || new URL(url).hostname,
    placement: args.placement ?? 'grid',
    folder_name: args.folder_name?.trim(),
  }
}

export interface ToolOptions {
  /** When called directly (outside Agent), enforce the same host scope and grant. */
  runtime?: PiBinding
  load: () => Promise<OrganizeSnapshot>
  frequent?: string[]
  checkpoint?: (draft: LayoutDraft) => Promise<void>
  pageLimit?: number
  signal: AbortSignal
}

function createDraftState(options: ToolOptions) {
  let snapshot: OrganizeSnapshot | undefined
  let draft: LayoutDraft | undefined
  const submitted = new Set<string>()
  const gridRefs = createGridReferences()
  const automaticFolders = new Set<string>()
  let selectedStyle: AgentToolParams<typeof arrangeParameters>['style']
  let original: OrganizeSnapshot | undefined
  const load = async () => {
    options.signal.throwIfAborted()
    snapshot ??= await options.load()
    options.signal.throwIfAborted()
    assertPublicSnapshot(snapshot)
    original ??= snapshot
    return snapshot
  }
  async function apply(change: DraftChange, replace = false) {
    const current = await load()
    const state = replace ? original! : current
    const websites = [...(state.websites ?? [])]
    const icons = [...state.icons]
    if (change.website) {
      const site = change.website
      const key = state.websiteKeys?.[site.url] ?? `preview-website-${icons.length}`
      change.keys = [key]
      if (!icons.some(icon => icon.key === key))
        icons.push({ key, name: site.display_name, item_type: 'website', target_leaf: '' })
      websites.push(site)
    } else if (change.keys) change.keys = resolveKeys(state, change.keys)
    const layout = changeLayout(state, change)
    const movesToDock = change.destination === 'dock' || change.website?.placement === 'dock'
    if (movesToDock && state.dockEnabled === false)
      throw new Error('The Dock is disabled. Ask the user to enable it in settings first.')
    if (!movesToDock && change.destination !== 'grid' && !change.moveFolder) {
      checkDock(initialLayout(current), layout)
    }
    const nextDraft = {
      layout,
      version: state.version,
      websites,
      sourcePreview: state.previewId
        ? { id: state.previewId, revision: state.previewRevision ?? 0 }
        : undefined,
    }
    options.signal.throwIfAborted()
    await options.checkpoint?.(nextDraft)
    draft = nextDraft
    if (!change.groups && !change.arrange && !change.compact) automaticFolders.clear()
    if (change.placement || change.compact) selectedStyle = undefined
    snapshot = { ...state, layout, dock: layout.dockKeys, icons, websites }
    const groups = draftGroups(layout)
    const feedback =
      change.placement && placementFeedback(layout, change.placement, options.pageLimit)
    return {
      ok: true,
      folders: groups.length,
      assigned: groups.flatMap(g => g.icon_keys).length,
      ungroupedOnGrid: ungroupedOnGrid(layout),
      ...layoutSummary(snapshot, Boolean(change.arrange), feedback),
    }
  }
  async function organize(args: AgentToolParams<typeof groupParameters>) {
    const current = await load()
    const replace = args.mode === 'replace'
    const state = replace ? original! : current
    const groups = args.groups.map(group => ({
      ...group,
      icon_keys: resolveKeys(state, group.icon_keys),
    }))
    const keys = groups.flatMap(group => group.icon_keys)
    const repeated = !replace && keys.find(key => submitted.has(key))
    if (repeated) throw new Error(`Duplicate icon: ${repeated}`)
    const base = initialLayout(original!)
    const originalRow =
      original!.scope === 'paged' ? base.slots?.slice(0, base.columns ?? 6) : undefined
    const before = new Set(
      initialLayout(state)
        .items.filter(item => item.type === 'folder')
        .map(item => item.id)
    )
    const arrange = {
      style: replace ? undefined : selectedStyle,
      frequent: options.frequent,
      originalRow,
      automaticFolders: replace ? undefined : automaticFolders,
    }
    const result = await apply({ groups, arrange }, replace)
    if (replace) {
      automaticFolders.clear()
      selectedStyle = undefined
    }
    const fixed = new Set(
      groups.filter(group => group.folder_size).map(group => categoryKey(group.folder_name))
    )
    for (const item of draft!.layout.items) {
      if (item.type !== 'folder') continue
      if (fixed.has(categoryKey(item.name))) automaticFolders.delete(`folder:${item.id}`)
      else if (!before.has(item.id)) automaticFolders.add(`folder:${item.id}`)
    }
    if (replace) submitted.clear()
    for (const key of keys) submitted.add(key)
    return result
  }
  async function arrange({
    priority: requested = [],
    style,
  }: AgentToolParams<typeof arrangeParameters>) {
    const state = await load()
    const layout = initialLayout(state)
    const outer = new Set(
      layout.items.flatMap(item =>
        item.type === 'folder' ? [`folder:${item.id}`] : item.type === 'icon' ? [item.key] : []
      )
    )
    const priority = requested.map(ref => {
      const id = ref.startsWith('folder:') ? ref : resolveKeys(state, [ref])[0]
      if (!outer.has(id) || layout.dockKeys.includes(id))
        throw new Error(`Expected a top-level icon or folder outside the Dock: ${ref}`)
      return id
    })
    if (new Set(priority).size !== priority.length) throw new Error('Expected distinct priorities')
    const result = await apply({ arrange: { frequent: options.frequent, priority, style } })
    selectedStyle = style
    return result
  }
  function result() {
    const groups = draft ? draftGroups(draft.layout) : []
    const used = new Set(groups.flatMap(group => group.icon_keys))
    const leftover = used.size
      ? snapshot!.icons.map(icon => icon.key).filter(key => !used.has(key))
      : []
    return {
      draft,
      groups,
      leftover,
      website_additions: draft?.websites ?? [],
      layoutVersion: snapshot?.version,
    }
  }
  function discard() {
    draft = undefined
    snapshot = original
    automaticFolders.clear()
    submitted.clear()
    selectedStyle = undefined
  }
  return { load, apply, organize, arrange, result, gridRefs, discard }
}

function editingTools({ apply, load, arrange, gridRefs }: ReturnType<typeof createDraftState>) {
  return [
    tool(
      'place_items',
      '按网格排版',
      'Paged only. Horizontal runs from 1-based page, row, column. Each grid key once, automatic widths. Move swaps together. Others stay fixed. Empty pages collapse.',
      obj({ runs: arr(obj({ page: int(), row: int(), column: int(), keys: arr(str()) })) }),
      async ({ runs }) => apply({ placement: { runs, refs: gridRefs(await load()) } })
    ),
    tool(
      'arrange_layout',
      '智能排版',
      'Presets keep groups and Dock. Paged: zones = four blocks, folders_only = only folders on page one. balanced = prioritize top-level keys or folder IDs in order.',
      arrangeParameters,
      arrange
    ),
    tool(
      'compact_layout',
      '紧凑排列',
      'Pack pages from the start, folders first. Preserve groups, Dock and named scroll grids.',
      obj({}),
      async () => apply({ compact: true })
    ),
    tool(
      'move_folder',
      '移动文件夹',
      'Move a folder by ID or unique name to a page or scroll grid. Start at 1. Move Dock folders only on explicit request.',
      obj({ folder: str(), page: int(), position: opt(int()) }),
      async ({ folder, ...args }) => apply({ ...args, moveFolder: folder })
    ),
    tool(
      'merge_folders',
      '合并文件夹',
      'Append source folders to the target, preserving its ID and order. Use IDs from get_layout.',
      obj({ target: str(), sources: arr(str()) }),
      async args => apply({ folder: args.target, mergeFrom: args.sources })
    ),
    tool(
      'create_folder',
      '创建文件夹',
      'Group icons locally. Use a descriptive name; a unique matching folder is reused.',
      obj(folderFields),
      async group => {
        return apply({
          groups: [{ ...group, icon_keys: resolveKeys(await load(), group.icon_keys) }],
        })
      }
    ),
    tool(
      'update_group',
      '更新分组',
      'Replace the membership of one folder, leaving other folders in place.',
      obj({ folder: str(), icon_keys: arr(str()) }),
      async args => apply({ folder: args.folder, keys: args.icon_keys })
    ),
    tool(
      'rename_folder',
      '重命名文件夹',
      'Rename one existing folder.',
      obj({ folder: str(), name: str() }),
      async args => {
        validateCategoryRename(initialLayout(await load()), args.folder, args.name)
        return apply(args)
      }
    ),
    tool(
      'resize_folder',
      '调整文件夹大小',
      'Set the size of an existing folder.',
      obj({ folder: str(), size }),
      async args => apply(args)
    ),
    tool(
      'dissolve_folder',
      '解散文件夹',
      'Ungroup a folder, keeping all icons.',
      obj({ folder: str() }),
      async args => apply(args)
    ),
    tool(
      'move_icons',
      '移动图标',
      'Move icons to a folder, grid or Dock. Page and position start at 1. Change the Dock only on explicit request.',
      obj({
        ...move,
        destination: oneOf(['folder', 'grid', 'dock']),
        folder: opt(str()),
        page: opt(int()),
      }),
      async ({ icon_keys, ...args }) => apply({ ...args, keys: icon_keys })
    ),
    tool(
      'move_to_dock',
      '调整固定栏',
      'Only on explicit request, move or reorder icons in the Dock. Position starts at 1.',
      obj(move),
      async args => apply({ destination: 'dock', keys: args.icon_keys, position: args.position })
    ),
    tool(
      'move_to_page',
      '移动到指定页面',
      'Move icons to a page or scroll grid. Start at 1. Batches spill into later pages. Move Dock icons only on explicit request.',
      obj({ ...move, page: int() }),
      async args =>
        apply({
          destination: 'grid',
          keys: args.icon_keys,
          position: args.position,
          page: args.page,
        })
    ),
  ]
}

export function createPiTools(options: ToolOptions) {
  let recheck: (() => void) | undefined
  const state = createDraftState({
    ...options,
    checkpoint: async draft => {
      recheck?.()
      await options.checkpoint?.(draft)
      recheck?.()
    },
  })
  const { load, apply } = state
  const read = async (args: { cursor?: number; limit?: number; query?: string }) =>
    readIcons(await load(), args, options.pageLimit ?? 200)
  const tools = [
    tool(
      'icons_list',
      '查看图标库',
      'Read current icons in pages; follow nextCursor until null. Use only the returned keys.',
      obj(paging),
      read
    ),
    tool(
      'search_icons',
      '搜索图标',
      'Find icons by name, folder, category or executable.',
      obj({ ...paging, query: str() }),
      read
    ),
    tool(
      'get_current_draft',
      '读取当前草稿',
      'Read current placements, including manual edits, in pages.',
      obj(paging),
      read
    ),
    tool(
      'get_layout',
      '读取布局',
      'Page or scroll grid from 1. i icon, f folder, w widget, . empty. Repeated keys span cells. Continue nextRow via start_row. cursor is for folders.',
      obj({ ...paging, page: opt(int()), start_row: opt(int()) }),
      async args => {
        const snapshot = await load()
        const layout = initialLayout(snapshot)
        const places = locations(snapshot)
        const refs = state.gridRefs(snapshot)
        const folders = layout.items.filter(item => item.type === 'folder')
        const counts = new Map<string, number>()
        for (const folder of folders) {
          const key = categoryKey(folder.name)
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
        const start = args.cursor ?? 0
        // Leave room for the grid on small models. Folder details have their own cursor.
        const folderLimit = options.pageLimit && options.pageLimit <= 6 ? 1 : options.pageLimit
        const limit = Math.min(args.limit ?? 50, folderLimit ?? 100)
        listIcons(snapshot, start, limit)
        const end = start + limit
        return {
          scope: snapshot.scope,
          dockEnabled: snapshot.dockEnabled,
          ungroupedOnGrid: ungroupedOnGrid(layout),
          ...layoutSummary(snapshot, true, {
            refs,
            page: args.page ?? 1,
            startRow: args.start_row,
            pageLimit: options.pageLimit,
          }),
          folders: folders.slice(start, end).map(f => ({
            key: refs.get('folder:' + f.id),
            id: `folder:${f.id}`,
            name: f.name,
            size: f.size,
            count: f.children.length,
            duplicateName: counts.get(categoryKey(f.name))! > 1 || undefined,
            placeholder: isPlaceholderName(f.name) || undefined,
            ...places.get(`folder:${f.id}`),
          })),
          nextCursor: end < folders.length ? end : null,
        }
      }
    ),
    tool(
      'organize_icons',
      '整理图标',
      'Group in batches. Exclude dock:true icons and folders. Same name reuses a folder. Replace resets this run. Check get_layout, then use place_items for pages.',
      groupParameters,
      state.organize
    ),
    ...editingTools(state),
    tool(
      'validate_layout',
      '校验布局',
      'Check the current draft for invalid or duplicate icons.',
      obj({}),
      async () => {
        const s = await load()
        checkDraft(
          initialLayout(s),
          s.icons.map(icon => icon.key)
        )
        return { ok: true }
      }
    ),
    tool(
      'get_user_preferences',
      '读取整理偏好',
      'Read confirmed layout preferences.',
      obj({}),
      async () => {
        const text = (await load()).preferences ?? ''
        const limit = Math.min(5000, (options.pageLimit ?? 200) * 30)
        return {
          preferences:
            text.length <= limit ? text : text.slice(0, limit).split('\n').slice(0, -1).join('\n'),
          truncated: text.length > limit,
        }
      }
    ),
    tool(
      'add_website_icon',
      '添加网页图标',
      'Propose a website only when requested.',
      websiteParameters,
      async args => {
        const s = await load()
        const website = websiteAddition(args, s.websites ?? [])
        await apply({ website })
        return { ok: true, url: website.url, draft: true }
      }
    ),
  ]
  const binding = options.runtime
  const catalog = !binding
    ? tools
    : tools.map((entry): AgentTool => {
        const info = legacyInfo(entry)
        const schema = compile(entry.parameters as Schema)
        return {
          ...entry,
          async execute(callId, args) {
            if (recheck) throw new Error('conflict')
            if (!schema.check(args) || !publicValue(args, binding.context.scope.protectedIds))
              throw new Error('invalid')
            if (binding.budget && !binding.budget('tool', info.id)) throw new Error('budget')
            const request = {
              signal: options.signal,
              confirmation: null,
              context: binding.context,
              callId,
            }
            let ids: string[] = []
            recheck = () => {
              const checked = checkAccess(binding, request, info, ids, args)
              if (!checked.ok) throw new Error(checked.reason)
            }
            try {
              recheck()
              ids = snapshotIds(await load())
              recheck()
              const result = await (entry as AgentTool).execute(callId, args, options.signal)
              recheck()
              if (!publicValue(result.details, binding.context.scope.protectedIds))
                throw new Error('protected')
              return result
            } finally {
              recheck = undefined
            }
          },
        }
      })
  const available =
    options.pageLimit && options.pageLimit <= 4
      ? catalog.flatMap(tool => {
          const description = compactToolDescriptions[tool.name]
          return description ? [{ ...tool, description }] : []
        })
      : catalog
  return { result: state.result, discard: state.discard, tools: available, catalog }
}

// Leave room for the latest tool response in a small context window.
const compactToolDescriptions: Record<string, string> = {
  icons_list: 'Read icons. Follow nextCursor.',
  search_icons: 'Search icons or folder ID.',
  organize_icons: 'Append groups outside Dock. Reuse names. Replace resets this run.',
  get_user_preferences: 'Read preferences.',
  arrange_layout: 'Order top-level keys or folder IDs. Zones and folders_only need pages.',
  place_items: 'Paged horizontal runs from 1. Each key once. Move swaps together.',
  compact_layout: 'Pack from first page.',
  get_layout: 'Read page or grid from 1. Continue nextRow via start_row.',
  move_to_dock: 'Explicit Dock requests only. Position from 1.',
  move_to_page: 'Move to page or grid from 1. Preserve Dock unless requested.',
  move_folder: 'Move a folder by ID. Start at 1.',
  merge_folders: 'Merge folders by ID.',
  rename_folder: 'Rename a folder.',
}
