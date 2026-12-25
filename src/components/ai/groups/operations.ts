import { arr, int, obj, oneOf, opt, str, type Static } from '@earendil-works/pi-schema'
import { SCROLL_GROUP_ICONS } from '../../icon-grid/model'

const id = str({ minLength: 1, maxLength: 256 })
const ids = arr(id, { minItems: 1, maxItems: 2000 })
const name = str({ minLength: 1, maxLength: 24 })
const icon = oneOf(SCROLL_GROUP_ICONS)
const position = opt(int({ minimum: 1, description: '1-based; omit to append' }))
const paging = { offset: opt(int({ minimum: 0 })), limit: opt(int({ minimum: 1, maximum: 100 })) }
export const querySchema = obj({
  groupId: opt(id),
  name: opt(name),
  order: opt(int({ minimum: 1 })),
  ...paging,
})
export type GroupQuery = Static<typeof querySchema>
export const groupSchemas = {
  'group.create': obj({ name, icon: opt(icon), position, itemIds: opt(ids) }),
  'group.edit': obj({ groupId: id, name: opt(name), icon: opt(icon) }),
  'group.move': obj({ itemIds: ids, targetId: id, position }),
  'group.sort': obj({ groupId: id, itemIds: ids }),
  'group.reorder': obj({ groupIds: ids }),
  'group.delete': obj({ groupIds: ids, targetId: opt(id) }),
  'group.merge': obj({ groupIds: ids, targetId: id, order: opt(oneOf(['sidebar', 'specified'])) }),
  'group.plan': obj({
    source: oneOf(['purpose', 'category', 'list']),
    itemIds: opt(ids),
    groups: opt(
      arr(obj({ name: opt(name), targetId: opt(id), icon: opt(icon), itemIds: ids }), {
        minItems: 1,
        maxItems: 100,
      })
    ),
  }),
  'layout.arrange': obj({
    groupIds: opt(ids),
    priority: opt(ids),
    style: opt(oneOf(['balanced', 'zones', 'folders_only'])),
  }),
  'folder.create': obj({
    groupId: opt(id),
    name: str({ minLength: 1, maxLength: 80 }),
    itemIds: arr(id, { minItems: 2, maxItems: 2000 }),
  }),
}
export type GroupActionId = keyof typeof groupSchemas
export type GroupCommand = {
  [K in GroupActionId]: { id: K; args: Static<(typeof groupSchemas)[K]> }
}[GroupActionId]
const coverage: Record<GroupActionId | 'group.query', [string, string, string]> = {
  'group.query': ['侧栏导航', 'GRP-01', 'P0-02'],
  'group.create': ['侧栏新增分组', 'GRP-02', 'P0-03'],
  'group.edit': ['侧栏编辑分组', 'GRP-02', 'P0-03'],
  'group.move': ['拖入侧栏分组', 'GRP-03', 'P0-03'],
  'group.sort': ['组内拖动排序', 'GRP-03', 'P0-03'],
  'group.reorder': ['侧栏拖动排序', 'GRP-03', 'P0-03'],
  'group.delete': ['侧栏删除分组', 'GRP-04', 'P0-04'],
  'group.merge': ['助手合并分组预览', 'GRP-05', 'P0-04'],
  'group.plan': ['助手侧栏规划预览', 'GRP-06', 'P0-05'],
  'layout.arrange': ['助手排版预览', 'AI-02', 'P0-05'],
  'folder.create': ['网格拖动创建文件夹', 'AI-02', 'P0-05'],
}
export const groupCoverage = Object.entries(coverage).map(
  ([key, [entry, requirement, acceptance]]) =>
    ({
      key,
      entry,
      capabilities: [key],
      desktopGoCli: [key],
      authorization:
        key === 'group.query'
          ? { risk: 'L0', handling: 'read' }
          : { risk: 'L1', handling: 'preview-only' },
      priority: 'P0',
      gap: null,
      tests: [requirement, acceptance],
    }) as const
)

export const descriptions: Record<GroupActionId | 'group.query', string> = {
  'group.query':
    '读取侧栏、按名称或序号定位，按 ID 分页读成员 / List sidebar groups; resolve by name or order, page members by groupId',
  'group.create': '新建侧栏分组 / Create sidebar group, optionally with members',
  'group.edit': '改名或换分组图标 / Rename or change sidebar icon by ID',
  'group.move':
    '移动图标或整夹 / Move top-level icons or whole folders to sidebar group, retaining relative order',
  'group.sort': '组内排序 / Supply complete member order for one group',
  'group.reorder': '侧栏重排 / Supply complete sidebar order without rearranging members',
  'group.delete':
    '删除分组并迁移成员 / Remove groups, append to survivor (default previous, else next)',
  'group.merge': '合并分组 / Append source groups to target in sidebar or specified order',
  'group.plan':
    '按用途、分类或清单分组 / Plan sidebar by accepted purpose or category with itemIds, or list with groups. Reuse groups; never edit categories or folders',
  'layout.arrange':
    '只排版 / Arrange within groupIds (required for sidebar) or pages; preserve membership',
  'folder.create':
    '只建文件夹 / Create folder from loose icons in one sidebar group (groupId) or paged layout',
}
