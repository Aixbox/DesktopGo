import { applyAiGroupsToLayout, type AiGroup, type AiIconInput } from '../../lib/aiOrganize'
import { getId, type FolderItem, type GridItem, type PersistedLayout } from '../icon-grid/model'
import { validateGroups } from './organizePlan'
import type { Arrangement } from './smartLayout'

export const categoryKey = (name: string) =>
  name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

export const isPlaceholderName = (name: string) =>
  /^(新文件夹|未命名分组|未命名文件夹|new folder|untitled folder)(?:\s*\(?\d+\)?)?$/.test(
    categoryKey(name)
  )

export function validateCategoryRename(layout: PersistedLayout, ref: string, name: string) {
  if (isPlaceholderName(name)) throw new Error('Use a descriptive category name')
  const key = categoryKey(name)
  const conflict = layout.items.some(
    item =>
      item.type === 'folder' &&
      categoryKey(item.name) === key &&
      `folder:${item.id}` !== ref &&
      categoryKey(item.name) !== categoryKey(ref)
  )
  if (conflict)
    throw new Error('Folder name already exists. Check members before using merge_folders.')
}

export function folderOf(items: GridItem[], ref: string) {
  const folders = items.filter(item => item.kind === 'folder')
  const byId = folders.find(item => getId(item) === ref)
  if (byId) return byId
  const matches = folders.filter(item => categoryKey(item.name) === categoryKey(ref))
  if (matches.length !== 1) throw new Error('Specify one existing folder ID from get_layout')
  return matches[0]
}

export function mergeFolders(items: GridItem[], target: FolderItem, sources: string[]) {
  const folders = sources.map(ref => folderOf(items, ref))
  const removed = new Set(folders)
  if (!removed.size || removed.has(target) || removed.size !== folders.length)
    throw new Error('Specify distinct source and target folders')
  const children = [...target.children, ...folders.flatMap(folder => folder.children)]
  return items
    .filter(item => item.kind !== 'folder' || !removed.has(item))
    .map(item => (item === target ? { ...target, children } : item))
}

function combineCategories(groups: AiGroup[]) {
  const categories = new Map<string, AiGroup>()
  for (const group of groups) {
    const key = categoryKey(group.folder_name)
    if (isPlaceholderName(group.folder_name))
      throw new Error('Use a descriptive category instead of a default folder name')
    const previous = categories.get(key)
    if (previous) {
      previous.icon_keys.push(...group.icon_keys)
      previous.folder_size ??= group.folder_size
    } else categories.set(key, { ...group, icon_keys: [...group.icon_keys] })
  }
  return categories
}

// On a wide tile the first two apps can be launched without opening the folder.
// Only reorder newly generated groups, never an existing hand-arranged folder.
function styleCategory(group: AiGroup, options: Arrangement, columns: number) {
  const ranks = new Map(options.frequent?.map((id, index) => [id, index]))
  const rank = (id: string) => ranks.get(id) ?? ranks.size
  const direct = group.icon_keys.some(id => ranks.has(id))
  group.folder_size = columns >= 4 && (direct || group.icon_keys.length >= 6) ? '2x1' : '1x1'
  if (direct) group.icon_keys.sort((a, b) => rank(a) - rank(b))
}

// Expand targets together before extracting any children. An icon moved from A to B
// in the same batch must not be retained in A or dissolve B halfway through the edit.
export function groupDraftItems(
  items: GridItem[],
  groups: AiGroup[],
  icons: AiIconInput[],
  arrange?: Arrangement,
  columns = 6
) {
  const categories = combineCategories(validateGroups(groups, icons, true))
  const assigned = new Set(groups.flatMap(group => group.icon_keys))
  const targets = new Map<string, FolderItem>()
  for (const item of items) {
    if (item.kind !== 'folder') continue
    const key = categoryKey(item.name)
    const group = categories.get(key)
    if (!group) continue
    if (targets.has(key))
      throw new Error(
        `Multiple folders named ${item.name}. Use get_layout and merge_folders or move_icons by ID.`
      )
    targets.set(key, item)
    const incoming = new Set(group.icon_keys)
    const retained = item.children
      .map(child => child.key)
      .filter(id => !assigned.has(id) || incoming.has(id))
    const existing = new Set(retained)
    group.icon_keys = [...retained, ...group.icon_keys.filter(id => !existing.has(id))]
    if (!arrange?.automaticFolders?.has(getId(item))) group.folder_size ??= item.size
  }
  const validated = validateGroups([...categories.values()], icons)
  // Give new categories a consistent one-row silhouette. Keep existing and
  // explicitly requested sizes, including large folders the user emphasized.
  if (arrange) {
    for (const group of validated) if (!group.folder_size) styleCategory(group, arrange, columns)
  }
  return applyAiGroupsToLayout(items, validated).map(item => {
    if (item.kind !== 'folder') return item
    const target = targets.get(categoryKey(item.name))
    return target ? { ...item, id: target.id, name: target.name } : item
  })
}
