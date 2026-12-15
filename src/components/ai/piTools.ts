import type { AgentTool, AgentToolParams } from '@earendil-works/pi-agent-core'
import { arr, int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import type { AiWebsiteAddition } from '../../lib/aiOrganizeSessions'
import { normalizeWebsiteUrl } from '../../lib/websiteIcon'
import { listIcons, type OrganizeSnapshot } from './organizePlan'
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

function homeSummary(snapshot: OrganizeSnapshot) {
  const { columns, pageSize, slots, items, coordinates } = initialLayout(snapshot)
  if (!slots || !columns || !pageSize || snapshot.scope !== 'paged') return undefined
  const types = new Map(
    items.map(item =>
      item.type === 'icon'
        ? ([item.key, 'I'] as const)
        : ([`${item.type}:${item.id}`, item.type === 'folder' ? 'F' : 'W'] as const)
    )
  )
  const cells = Array<string>(pageSize).fill('.')
  const counts = { folders: 0, icons: 0, widgets: 0 }
  slots.slice(0, pageSize).forEach((id, index) => {
    if (!id) return
    const type = types.get(id)
    if (type === 'F') counts.folders++
    if (type === 'I') counts.icons++
    if (type === 'W') counts.widgets++
    cells[index] = type ?? '?'
  })
  for (const entry of coordinates ?? []) {
    for (const cell of entry.cells) {
      if (cell.page === 0 && cell.row * columns + cell.col < pageSize)
        cells[cell.row * columns + cell.col] = types.get(entry.id) ?? '?'
    }
  }
  const rows = Array.from({ length: Math.ceil(pageSize / columns) }, (_, i) =>
    cells.slice(i * columns, (i + 1) * columns).join('')
  )
  return {
    ...counts,
    foldersOnly: counts.folders > 0 && cells.every(cell => cell === '.' || cell === 'F'),
    rows,
  }
}

function pageSummary(snapshot: OrganizeSnapshot) {
  const layout = initialLayout(snapshot)
  const { columns, pageSize, slots } = layout
  if (snapshot.scope === 'scroll')
    return {
      grids: layout.scrollGroups?.map(grid => ({ name: grid.name, items: grid.itemIds.length })),
    }
  if (!slots || !pageSize) return {}
  const itemsPerPage = Array<number>(Math.ceil(slots.length / pageSize)).fill(0)
  slots.forEach((id, index) => {
    if (id) itemsPerPage[Math.floor(index / pageSize)]++
  })
  const occupiedCells = itemsPerPage.map(() => 0)
  for (const entry of layout.coordinates ?? []) {
    for (const cell of entry.cells) occupiedCells[cell.page]++
  }
  return {
    columns,
    pageSize,
    itemsPerPage,
    occupiedCells: layout.coordinates?.length ? occupiedCells : undefined,
  }
}

function firstRow(snapshot: OrganizeSnapshot) {
  const layout = initialLayout(snapshot)
  const order = layout.slots
  if (snapshot.scope === 'scroll' || !order || !layout.columns) return undefined
  const refs = new Map(snapshot.icons.map((icon, index) => [icon.key, `i${index + 1}`]))
  return order
    .slice(0, layout.columns)
    .map(id => (id ? (refs.get(id) ?? (id.startsWith('folder:') ? id : 'widget')) : null))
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
  const automaticFolders = new Set<string>()
  let selectedStyle: AgentToolParams<typeof arrangeParameters>['style']
  let original: OrganizeSnapshot | undefined
  const load = async () => {
    options.signal.throwIfAborted()
    snapshot ??= await options.load()
    options.signal.throwIfAborted()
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
    if (!change.groups && !change.arrange && !change.compact) automaticFolders.clear()
    snapshot = { ...state, layout, dock: layout.dockKeys, icons, websites }
    draft = {
      layout,
      version: state.version,
      websites,
      sourcePreview: state.previewId
        ? { id: state.previewId, revision: state.previewRevision ?? 0 }
        : undefined,
    }
    await options.checkpoint?.(draft)
    const groups = draftGroups(layout)
    return {
      ok: true,
      folders: groups.length,
      assigned: groups.flatMap(g => g.icon_keys).length,
      ...pageSummary(snapshot),
      home: change.arrange ? homeSummary(snapshot) : undefined,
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
  return { load, apply, organize, arrange, result }
}

function editingTools({ apply, load, arrange }: ReturnType<typeof createDraftState>) {
  return [
    tool(
      'arrange_layout',
      '智能排版',
      'Keep groups and Dock. Paged styles: zones = folders above icons in four blocks with row/column gaps; folders_only = reserve page one for folders, move everything else to later pages. balanced = prioritize direct access. priority: ordered top-level keys or folder IDs.',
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
      'Move a whole folder by ID or unique name to a page or scroll grid. Page and position start at 1.',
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
      'Move icons to a folder by name, a grid page or the dock. Page and position start at 1.',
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
      'Move or reorder icons in the dock. Position starts at 1.',
      obj(move),
      async args => apply({ destination: 'dock', keys: args.icon_keys, position: args.position })
    ),
    tool(
      'move_to_page',
      '移动到指定页面',
      'Move icons to a page or scroll grid. Page and position start at 1. Batches spill into later pages. For a folder-only home use arrange_layout with folders_only.',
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
  const state = createDraftState(options)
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
      'List folders, counts and home.rows: F folder, I icon, W widget, . empty. Use search_icons with folder ID for members.',
      obj(paging),
      async args => {
        const snapshot = await load()
        const layout = initialLayout(snapshot)
        const places = locations(snapshot)
        const folders = layout.items.filter(item => item.type === 'folder')
        const counts = new Map<string, number>()
        for (const folder of folders) {
          const key = categoryKey(folder.name)
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
        const start = args.cursor ?? 0
        const limit = Math.min(args.limit ?? 50, options.pageLimit ?? 100)
        listIcons(snapshot, start, limit)
        const end = start + limit
        return {
          scope: snapshot.scope,
          ...pageSummary(snapshot),
          firstRowAnchors: firstRow(snapshot),
          home: homeSummary(snapshot),
          folders: folders.slice(start, end).map(f => ({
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
      'Group and balance all pages. Append batches; same category adds to its folder. Replace resets this run.',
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
  const minimal = options.pageLimit && options.pageLimit <= 4
  const available = minimal
    ? tools.filter(t =>
        [
          'icons_list',
          'search_icons',
          'organize_icons',
          'get_user_preferences',
          'arrange_layout',
          'compact_layout',
          'get_layout',
          'move_folder',
          'merge_folders',
          'rename_folder',
        ].includes(t.name)
      )
    : tools
  return { result: state.result, tools: available }
}
