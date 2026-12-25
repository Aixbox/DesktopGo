import { compile } from '@earendil-works/pi-schema'
import { getId, type ScrollGroupIcon, type PersistedLayout } from '../../icon-grid/model'
import {
  commitScrollFolderCreation,
  commitScrollGroupItemOrder,
  createScrollGroup,
  placeItemsInScrollGroup,
  scrollGroupDestination,
} from '../../icon-grid/scroll/scrollGroupLayout'
import { buildPersistedLayout } from '../../icon-grid/services/layoutStore'
import {
  checkScope,
  refuse,
  success,
  type LayoutDraft,
  type OperationContext,
  type PlanDiff,
  type Refusal,
  type Result,
} from '../contracts/index'
import { checkDraft, draftItems } from '../draftLayout'
import { categoryKey } from '../draftFolders'
import { draftPositions } from '../draftPositions'
import { layoutSections } from '../smartLayout'
import { gridKeys } from '../settings/catalog'
import { protection, validMeasurement, type GroupSnapshot } from './baseline'
import { groupSchemas, type GroupCommand } from './operations'

export interface GroupChange {
  /** Local only; the public result never contains either raw layout. */
  before: LayoutDraft
  preview: LayoutDraft
  currentGroupId: string | null
  diffs: Extract<PlanDiff, { kind: 'action' }>[]
  targetIds: string[]
  unresolved: string[]
  migrations: { sourceId: string; targetId: string; itemIds: string[] }[]
  createdIds: string[]
}
class Rejection extends Error {
  reason: Refusal
  constructor(reason: Refusal) {
    super(reason)
    this.reason = reason
  }
}
function requireCondition(ok: unknown, reason: Refusal = 'invalid'): asserts ok {
  if (!ok) throw new Rejection(reason)
}
function unique(ids: string[]) {
  requireCondition(new Set(ids).size === ids.length)
}
function permutation(ids: string[], expected: string[]) {
  unique(ids)
  const expectedSet = new Set(expected)
  requireCondition(ids.length === expected.length && ids.every(id => expectedSet.has(id)))
}
function label(name: string, max = 24) {
  const value = name.trim()
  requireCondition(value && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value))
  return value
}
const itemId = (item: PersistedLayout['items'][number]) =>
  item.type === 'icon' ? item.key : `${item.type}:${item.id}`
const iconKeys = (layout: PersistedLayout) =>
  layout.items.flatMap(i => (i.type === 'icon' ? [i.key] : i.type === 'folder' ? i.children : []))
const outerIds = (layout: PersistedLayout) =>
  layout.items.map(itemId).filter(id => !layout.dockKeys.includes(id))
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function calculate(
  state: GroupSnapshot,
  context: OperationContext,
  command: GroupCommand
): GroupChange {
  const before = state.preview
  const { mode, settings, measurement, layoutRevision, original } = before
  const scroll = mode === 'scroll'
  requireCondition(context.mode !== 'suggest', 'denied')
  requireCondition(
    context.baseline === settings.baseline &&
      (original?.revision ?? 0) === layoutRevision &&
      (settings.target.launchpadGridViewMode ?? context.layoutMode) === mode,
    'conflict'
  )
  requireCondition(validMeasurement(before), 'unavailable')
  const modeDiff = settings.diffs.find(d => d.key === 'launchpadGridViewMode')
  requireCondition(mode === context.layoutMode || modeDiff?.target === mode, 'conflict')
  requireCondition(
    scroll || command.id === 'layout.arrange' || command.id === 'folder.create',
    'unavailable'
  )
  const base = before.draft
  // Never accept a Dock-off rendering projection as the editable or durable draft.
  if (original) {
    const pins = original.dockKeys.map(id => id?.replace(/^(desktop|customapp):/, '') ?? null)
    requireCondition(equal(pins, base.dockKeys), 'conflict')
  }
  const keys = iconKeys(base)
  unique(keys)
  checkDraft(base, keys)
  const preview = structuredClone(before)
  const layout = preview.draft
  let groups = layout.scrollGroups ?? []
  const outer = outerIds(layout)
  if (scroll) {
    requireCondition(groups.length, 'missing')
    permutation(
      groups.flatMap(g => g.itemIds),
      outer
    )
    unique([
      ...groups.map(g => g.id),
      ...keys,
      ...layout.items.filter(i => i.type !== 'icon').map(itemId),
    ])
  } else requireCondition(!groups.length)
  const { protectedIds, children, visible } = protection(state, context)
  const targets = new Set<string>()
  const migrations: GroupChange['migrations'] = []
  const createdIds: string[] = []
  const unresolved: string[] = []
  function touch(id: string) {
    requireCondition(!protectedIds.has(id), 'protected')
    requireCondition(visible(id), 'denied')
    targets.add(id)
  }
  function member(id: string) {
    touch(id)
    children.get(id)?.forEach(touch)
  }
  function find(id: string) {
    touch(id)
    const group = groups.find(g => g.id === id)
    requireCondition(group, 'missing')
    return group
  }
  const used = new Set([
    ...groups.map(g => g.id),
    ...(original?.scrollGroups ?? []).map(g => g.id),
    ...layout.items.map(itemId),
    ...keys,
  ])
  function create(name: string, icon: ScrollGroupIcon = 'grid', position = groups.length + 1) {
    name = label(name)
    requireCondition(!groups.some(g => categoryKey(g.name) === categoryKey(name)), 'conflict')
    requireCondition(position <= groups.length + 1)
    const id = state.reservedGroupIds.find(id => !used.has(id) && visible(id))
    requireCondition(id && id.trim() === id, 'denied')
    touch(id)
    const group = createScrollGroup(name, icon, groups, id)
    groups.splice(position - 1, 0, group)
    used.add(id)
    createdIds.push(id)
    return id
  }
  function move(ids: string[], targetId: string, position?: number, retain = false) {
    unique(ids)
    ids.forEach(member)
    find(targetId)
    const selected = new Set(ids)
    const moved: string[] = []
    let found = 0
    for (const source of groups) {
      const itemIds = source.itemIds.filter(id => selected.has(id))
      found += itemIds.length
      if (!itemIds.length || (retain && source.id === targetId)) continue
      requireCondition(source.id !== targetId)
      touch(source.id)
      moved.push(...itemIds)
      migrations.push({ sourceId: source.id, targetId, itemIds })
    }
    requireCondition(found === ids.length, 'missing')
    groups = placeItemsInScrollGroup(groups, targetId, moved)
    if (position !== undefined) {
      const order = find(targetId).itemIds.filter(id => !selected.has(id))
      requireCondition(position <= order.length + 1)
      order.splice(position - 1, 0, ...moved)
      groups = commitScrollGroupItemOrder(groups, targetId, order)
    }
  }
  function measuredItems() {
    const items = draftItems(layout)
    permutation(items.map(getId), layout.items.map(itemId))
    return items
  }
  function reflow(
    items: ReturnType<typeof draftItems>,
    priority?: string[],
    style?: 'balanced' | 'folders_only' | 'zones'
  ) {
    const metrics = {
      ...layout,
      columns: measurement.columns,
      pageSize: measurement.columns * measurement.rows,
    }
    const workspace = items.filter(i => !layout.dockKeys.includes(getId(i)))
    const grid = draftPositions(
      metrics,
      workspace,
      command.id === 'layout.arrange' ? { arrange: { priority, style } } : {},
      false
    )
    const updated = buildPersistedLayout(
      items,
      grid.slots,
      layout.dockKeys,
      grid.pageSize,
      grid.columns,
      measurement.geometryKey,
      groups,
      layout.folderProfileId,
      layout.hotseatEntries
    )
    Object.assign(layout, {
      slots: updated.slots,
      columns: updated.columns,
      pageSize: updated.pageSize,
      geometryKey: updated.geometryKey,
      coordinates: updated.coordinates,
    })
    delete layout.placements
  }
  switch (command.id) {
    case 'group.create': {
      const { name, icon, position, itemIds } = command.args
      const target = create(name, icon, position)
      if (itemIds) move(itemIds, target)
      break
    }
    case 'group.edit': {
      const { groupId, name, icon } = command.args
      const group = find(groupId)
      requireCondition(name !== undefined || icon)
      if (name !== undefined) {
        const next = label(name)
        requireCondition(
          categoryKey(next) === categoryKey(group.name) ||
            !groups.some(g => categoryKey(g.name) === categoryKey(next)),
          'conflict'
        )
        group.name = next
      }
      if (icon) group.icon = icon
      break
    }
    case 'group.move':
      move(command.args.itemIds, command.args.targetId, command.args.position)
      break
    case 'group.sort': {
      const { groupId, itemIds } = command.args
      permutation(itemIds, find(groupId).itemIds)
      itemIds.forEach(member)
      groups = commitScrollGroupItemOrder(groups, groupId, itemIds)
      break
    }
    case 'group.reorder': {
      const { groupIds } = command.args
      permutation(
        groupIds,
        groups.map(g => g.id)
      )
      groups = groupIds.map(find)
      break
    }
    case 'group.merge':
    case 'group.delete': {
      const { groupIds, targetId } = command.args
      unique(groupIds)
      const removed = new Set(groupIds)
      const sources = groupIds.map(find)
      requireCondition(removed.size < groups.length && (!targetId || !removed.has(targetId)))
      const explicit = targetId ? find(targetId) : undefined
      const ordered =
        command.id === 'group.merge' && command.args.order === 'specified'
          ? sources
          : groups.filter(g => removed.has(g.id))
      for (const source of ordered) {
        const target = explicit ?? scrollGroupDestination(groups, removed, source.id)
        requireCondition(target)
        touch(target.id)
        source.itemIds.forEach(member)
        target.itemIds.push(...source.itemIds)
        migrations.push({ sourceId: source.id, targetId: target.id, itemIds: [...source.itemIds] })
      }
      groups = groups.filter(g => !removed.has(g.id))
      break
    }
    case 'group.plan': {
      const { source, itemIds, groups: requested } = command.args
      if (source === 'list') {
        requireCondition(requested && !itemIds)
        unique(requested.flatMap(g => g.itemIds))
      } else requireCondition(itemIds && !requested)
      const buckets = new Map<string, { name: string; itemIds: string[] }>()
      if (source !== 'list' && itemIds) {
        unique(itemIds)
        const labels = new Map<string, string | undefined>()
        for (const entry of state.classification ?? []) {
          const name = entry[source]?.trim()
          labels.set(
            entry.id,
            labels.has(entry.id) && labels.get(entry.id) !== name ? undefined : name
          )
        }
        for (const id of itemIds) {
          member(id)
          requireCondition(outer.includes(id), 'missing')
          const owner = find(groups.find(g => g.itemIds.includes(id))!.id)
          const name = labels.get(id)?.trim()
          if (!name || name.length > 24) {
            unresolved.push(id)
            continue
          }
          if (categoryKey(owner.name) === categoryKey(name)) continue
          const key = categoryKey(name)
          const bucket = buckets.get(key) ?? { name, itemIds: [] as string[] }
          bucket.itemIds.push(id)
          buckets.set(key, bucket)
        }
      }
      const requests: NonNullable<typeof requested> = requested ?? [...buckets.values()]
      for (const entry of requests) {
        let target = entry.targetId
        if (target) requireCondition(!entry.name && !entry.icon)
        else {
          requireCondition(entry.name)
          const matches = groups.filter(g => categoryKey(g.name) === categoryKey(entry.name!))
          requireCondition(matches.length <= 1, 'conflict')
          target = matches[0]?.id ?? create(entry.name, entry.icon)
        }
        move(entry.itemIds, target, undefined, true)
      }
      break
    }
    case 'layout.arrange': {
      const { groupIds, priority, style } = command.args
      const items = measuredItems()
      const byId = new Map(items.map(i => [getId(i), i]))
      if (priority) unique(priority)
      if (scroll) {
        requireCondition(groupIds && (!style || style === 'balanced'))
        unique(groupIds)
        const selected = groupIds.map(find)
        const movable = new Set(
          selected
            .flatMap(g => g.itemIds)
            .filter(id => visible(id) && children.get(id)?.every(visible) !== false)
        )
        requireCondition(priority?.every(id => movable.has(id)) ?? true, 'denied')
        for (const group of selected) {
          const ids = group.itemIds.filter(id => movable.has(id))
          ids.forEach(member)
          const sorted = layoutSections(
            ids.map(id => byId.get(id)!),
            ids,
            measurement.columns,
            { priority }
          )
            .flat()
            .map(getId)
          let n = 0
          group.itemIds = group.itemIds.map(id => (movable.has(id) ? sorted[n++] : id))
        }
      } else {
        requireCondition(!groupIds && (priority?.every(id => outer.includes(id)) ?? true))
        priority?.forEach(member)
        reflow(items, priority, style)
      }
      break
    }
    case 'folder.create': {
      const { groupId, itemIds, name } = command.args
      const folderId = state.reservedFolderId
      requireCondition(
        folderId && folderId.startsWith('folder:') && folderId.length > 7 && !used.has(folderId),
        'denied'
      )
      touch(folderId)
      unique(itemIds)
      itemIds.forEach(member)
      const selected = new Set(itemIds)
      const icons = measuredItems().filter(i => i.kind === 'icon' && selected.has(i.key))
      requireCondition(icons.length === itemIds.length)
      requireCondition(
        !layout.items.some(i => i.type === 'folder' && categoryKey(i.name) === categoryKey(name)),
        'conflict'
      )
      const order = scroll ? find(groupId ?? '').itemIds : (layout.slots ?? [])
      requireCondition(scroll || !groupId)
      const keys = order.filter((id): id is string => !!id && selected.has(id))
      permutation(keys, itemIds)
      const folder = {
        type: 'folder' as const,
        id: folderId.slice(7),
        name: label(name, 80),
        size: '1x1' as const,
        children: keys,
      }
      layout.items = layout.items.flatMap(i =>
        itemId(i) === keys[0] ? [folder] : selected.has(itemId(i)) ? [] : [i]
      )
      if (scroll)
        groups = commitScrollFolderCreation({
          groups,
          previewItemIds: null,
          sourceIds: keys.slice(1),
          targetId: keys[0],
          folderId,
        })
      layout.slots =
        layout.slots?.map(id => (id === keys[0] ? folderId : id && selected.has(id) ? null : id)) ??
        null
      reflow(measuredItems())
      createdIds.push(folderId)
      break
    }
  }
  if (scroll) {
    layout.scrollGroups = groups
    layout.scrollGroupItemsExplicit = true
    permutation(
      groups.flatMap(g => g.itemIds),
      outerIds(layout)
    )
    for (const old of base.scrollGroups!) {
      const next = groups.find(g => g.id === old.id)
      if (!equal(next, old)) touch(old.id)
      old.itemIds.forEach((id, n) => {
        if (protectedIds.has(id)) requireCondition(next?.itemIds[n] === id, 'protected')
      })
    }
  } else {
    const anchors = new Map(layout.slots?.map((id, index) => [id, index]))
    const previous = new Map(base.slots?.map((id, index) => [id, index]))
    for (const id of outer) if (anchors.get(id) !== previous.get(id)) member(id)
    permutation(
      (layout.slots ?? []).filter((id): id is string => !!id),
      outerIds(layout)
    )
  }
  delete layout.checksum
  checkDraft(layout, keys)
  const targetIds = [...targets]
  const summary = (l: PersistedLayout) =>
    JSON.stringify({
      groups: l.scrollGroups?.flatMap((g, i) =>
        targets.has(g.id)
          ? [
              {
                id: g.id,
                name: g.name,
                icon: g.icon,
                order: i + 1,
                members: g.itemIds.flatMap((id, index) => (targets.has(id) ? [{ id, index }] : [])),
              },
            ]
          : []
      ),
      slots: scroll
        ? undefined
        : l.slots?.flatMap((id, i) => (id && targets.has(id) ? [{ id, index: i }] : [])),
      folders: l.items.flatMap(i =>
        i.type === 'folder' && createdIds.includes(itemId(i))
          ? [{ id: itemId(i), name: i.name }]
          : []
      ),
    })
  const old = summary(base),
    next = summary(layout)
  const diffs: GroupChange['diffs'] =
    old === next
      ? []
      : [
          {
            id: `${command.id}:${before.planId}:${before.revision}`,
            kind: 'action',
            capabilityId: command.id,
            capabilityVersion: 1,
            targetIds,
            before: old,
            after: next,
            dependsOn: settings.diffs
              .filter(
                d =>
                  d.key === 'launchpadGridViewMode' ||
                  ((command.id === 'layout.arrange' || command.id === 'folder.create') &&
                    gridKeys.some(k => k === d.key))
              )
              .map(d => d.id),
            risk: 'L2',
            preview: 'live',
            recovery: 'undo',
          },
        ]
  if (!diffs.length) preview.draft = structuredClone(base)
  const currentGroupId =
    migrations.find(
      m => m.sourceId === state.currentGroupId && !groups.some(g => g.id === m.sourceId)
    )?.targetId ?? state.currentGroupId
  return {
    before: structuredClone(before),
    preview,
    currentGroupId,
    diffs,
    targetIds,
    createdIds,
    migrations,
    unresolved,
  }
}

/** Pure host-side calculation. The registry additionally rechecks the live grant. */
export function planGroupChange(
  snapshot: GroupSnapshot,
  context: OperationContext,
  command: GroupCommand
): Result<GroupChange> {
  try {
    if (
      !Object.prototype.hasOwnProperty.call(groupSchemas, command.id) ||
      !compile(groupSchemas[command.id]).check(command.args)
    )
      return refuse('invalid')
    const result = calculate(snapshot, context, command)
    const scope = checkScope(context.scope, command.id, result.targetIds)
    return scope.ok ? success(result) : refuse(scope.reason)
  } catch (error) {
    return refuse(error instanceof Rejection ? error.reason : 'invalid')
  }
}
