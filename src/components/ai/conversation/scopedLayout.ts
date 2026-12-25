import { obj, str } from '@earendil-works/pi-schema'
import { getId } from '../../icon-grid/model'
import {
  type CapabilityRegistry,
  type ExecutionRequest,
  type OperationContext,
  type PersistedLayout,
  checkScope,
  refuse,
  success,
} from '../contracts/index'
import {
  groupSchemas,
  publicLabel,
  type GroupHost,
  type GroupSnapshot,
  type GroupChange,
  type GroupCommand,
} from '../groups/index'
import { layoutSections } from '../smartLayout'
import { categoryKey, validateCategoryRename } from '../draftFolders'
import { checkDraft, draftItems } from '../draftLayout'
import { ensure, unwrap, PlanError } from '../plans/journal'
import type { ActionDiff } from '../plans/index'
import { equal } from '../plans/layout'

type Rename = { id: 'folder.rename'; args: { folderId: string; name: string } }
type Command = Rename | Extract<GroupCommand, { id: 'folder.create' | 'layout.arrange' }>
const keys = (layout: PersistedLayout) =>
  layout.items.flatMap(i => (i.type === 'folder' ? i.children : i.type === 'icon' ? [i.key] : []))
export function explicitFolder(layout: PersistedLayout, ctx: OperationContext) {
  return layout.items
    .filter(i => i.type === 'folder')
    .find(f => ctx.selectedIds.includes(`folder:${f.id}`))
}
export function folderRenameDiff(
  base: PersistedLayout,
  next: PersistedLayout,
  ctx: OperationContext
): ActionDiff | undefined {
  const folder = explicitFolder(base, ctx)
  if (!folder) return
  const id = `folder:${folder.id}`
  const updated = explicitFolder(next, ctx)
  ensure(
    updated &&
      ctx.selectedIds.length === 1 &&
      equal(
        base.items.map(i => (i === folder ? { ...folder, name: updated.name } : i)),
        next.items
      ),
    'protected'
  )
  if (folder.name === updated.name) return
  unwrap(checkScope(ctx.scope, 'folder.rename', [id]))
  validateCategoryRename(base, id, updated.name)
  return {
    kind: 'action',
    id: `folder.rename:${id}`,
    capabilityId: 'folder.rename',
    capabilityVersion: 1,
    targetIds: [id],
    before: folder.name,
    after: updated.name,
    risk: 'L2',
    preview: 'live',
    recovery: 'undo',
    dependsOn: [],
  }
}
// W03's general paged reflow may touch every slot. For a narrow selection sort
// just its one-cell anchors, leaving holes, widgets and other pages unchanged.
function calculate(snapshot: GroupSnapshot, ctx: OperationContext, cmd: Command): GroupChange {
  const before = snapshot.preview,
    preview = structuredClone(before),
    draft = preview.draft
  const createdIds: string[] = [],
    targets: string[] = []
  const slots = draft.slots ?? []
  const movable = slots.filter(
    (id): id is string =>
      !!id &&
      checkScope(ctx.scope, cmd.id, [id]).ok &&
      draft.items.some(i => i.type === 'icon' && i.key === id && (!i.size || i.size === '1x1'))
  )
  if (cmd.id === 'folder.rename') {
    const { folderId, name } = cmd.args
    const folder = explicitFolder(draft, ctx)
    ensure(
      folder && `folder:${folder.id}` === folderId && name.trim() && name === publicLabel(name),
      'invalid'
    )
    validateCategoryRename(draft, folderId, name)
    folder.name = name.trim()
    targets.push(folderId)
  } else if (cmd.id === 'layout.arrange') {
    const { priority, style, groupIds } = cmd.args
    ensure(
      !groupIds &&
        movable.length &&
        (!priority ||
          (new Set(priority).size === priority.length &&
            priority.every(id => movable.includes(id)))),
      'denied'
    )
    const order = layoutSections(
      draftItems(draft).filter(i => movable.includes(getId(i))),
      movable,
      preview.measurement.columns,
      { priority, style }
    )
      .flat()
      .map(getId)
    ensure(equal([...order].sort(), [...movable].sort()), 'invalid')
    let index = 0
    draft.slots = slots.map(id => (id && movable.includes(id) ? order[index++] : id))
    targets.push(...movable)
  } else {
    const { itemIds, name, groupId } = cmd.args,
      id = snapshot.reservedFolderId
    ensure(
      !groupId &&
        id &&
        itemIds.length >= 2 &&
        new Set(itemIds).size === itemIds.length &&
        itemIds.every(i => movable.includes(i)),
      'denied'
    )
    ensure(
      name.trim() &&
        publicLabel(name) === name &&
        !draft.items.some(
          i =>
            i.type === 'folder' &&
            (categoryKey(i.name) === categoryKey(name) || `folder:${i.id}` === id)
        ),
      'invalid'
    )
    const children = movable.filter(key => itemIds.includes(key))
    draft.items = draft.items.flatMap(i =>
      i.type !== 'icon' || !children.includes(i.key)
        ? [i]
        : i.key === children[0]
          ? [
              {
                type: 'folder' as const,
                id: id.slice(7),
                name: name.trim(),
                children,
                size: '1x1' as const,
              },
            ]
          : []
    )
    draft.slots = slots.map(key =>
      key === children[0] ? id : key && children.includes(key) ? null : key
    )
    targets.push(id, ...children)
    createdIds.push(id)
  }
  unwrap(checkScope(ctx.scope, cmd.id, targets))
  if (!equal(slots, draft.slots)) {
    delete draft.coordinates
    delete draft.placements
  }
  delete draft.checksum
  checkDraft(draft, keys(before.draft))
  const diff: ActionDiff = {
    kind: 'action',
    id: `${cmd.id}:${targets[0]}`,
    capabilityId: cmd.id,
    capabilityVersion: 1,
    targetIds: targets,
    before: JSON.stringify(targets.map(id => [id, slots.indexOf(id)])),
    after: JSON.stringify(cmd.args),
    risk: 'L2',
    preview: 'live',
    recovery: 'undo',
    dependsOn: [],
  }
  return {
    before,
    preview,
    currentGroupId: snapshot.currentGroupId,
    diffs: [diff],
    targetIds: targets,
    createdIds,
    migrations: [],
    unresolved: [],
  }
}
export function registerScopedLayout(
  registry: CapabilityRegistry,
  host: GroupHost,
  paged: boolean
) {
  const defs = [
    {
      id: 'folder.rename',
      description: '仅给已选文件夹改名 / Rename selected folder only',
      parameters: obj({ folderId: str(), name: str({ maxLength: 80 }) }),
    },
    ...(paged
      ? [
          {
            id: 'layout.arrange',
            description: '在已选分页位置内按 priority 排序 / Sort selected page anchors',
            parameters: groupSchemas['layout.arrange'],
          },
          {
            id: 'folder.create',
            description: '仅用已选散落图标创建文件夹 / Group selected loose icons only',
            parameters: groupSchemas['folder.create'],
          },
        ]
      : []),
  ]
  for (const def of defs) {
    const checked = new WeakMap<object, GroupChange>()
    function resolve(args: object, ctx: OperationContext) {
      try {
        const state = host.read(ctx)
        ensure(state, 'unavailable')
        const change = calculate(state, ctx, { id: def.id, args } as Command)
        checked.set(args, change)
        return success(change.targetIds)
      } catch (e) {
        return refuse(e instanceof PlanError ? e.reason : 'invalid')
      }
    }
    registry.register<typeof def.parameters, unknown>({
      ...def,
      version: 1,
      aliases: ['folder', '分页', '文件夹'],
      dependencies: [],
      objectTypes: ['folder', 'icon'],
      risk: 'L1',
      previewable: true,
      recoverable: true,
      resolve,
      async execute(args, request: ExecutionRequest) {
        const change = checked.get(args)
        if (!change || !equal(change.before, host.read(request.context)?.preview))
          return refuse('conflict')
        return host.stage(change, request)
      },
    })
  }
}
