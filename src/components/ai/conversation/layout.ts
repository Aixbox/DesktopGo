import {
  checkScope,
  type LayoutDraft,
  type OperationContext,
  type PersistedLayout,
  type ScrollGroupMeta,
} from '../contracts/index'
import {
  initializeGroupLayout,
  planGroupChange,
  type GroupCommand,
  type GroupSnapshot,
} from '../groups/index'
import type { ActionDiff, LayoutPipeline } from '../plans'
import { ensure, unwrap } from '../plans/journal'
import { equal } from '../plans/layout'
import type { Inventory } from './scope'
import { folderRenameDiff } from './scopedLayout'

type Build = Parameters<LayoutPipeline['build']>[0]
const owner = (groups: ScrollGroupMeta[], id: string) => groups.find(g => g.itemIds.includes(id))
const meta = ({ id, name, icon }: ScrollGroupMeta) => ({ id, name, icon })
const key = (action: string, id: string) => `${action}:${id}`
// Recompute the final net change, not the model's list of calls. A manual return to
// the source container therefore removes that move (and its confirmation) entirely.
export function summarize(
  base: PersistedLayout,
  next: PersistedLayout,
  context: OperationContext,
  settings: LayoutDraft['settings'],
  hint?: ActionDiff
) {
  const before = base.scrollGroups ?? [],
    after = next.scrollGroups ?? []
  const changes: ActionDiff[] = []
  const mode = settings.diffs.filter(d => d.key === 'launchpadGridViewMode').map(d => d.id)
  function add(
    capabilityId: string,
    id: string,
    targetIds: string[],
    old: unknown,
    value: unknown,
    dependsOn: string[] = []
  ) {
    const targets = [...new Set(targetIds)]
    unwrap(checkScope(context.scope, capabilityId, targets))
    changes.push({
      kind: 'action',
      id: key(capabilityId, id),
      capabilityId,
      capabilityVersion: 1,
      targetIds: targets,
      before: JSON.stringify(old),
      after: JSON.stringify(value),
      risk: 'L2',
      preview: 'live',
      recovery: 'undo',
      dependsOn: [...mode, ...dependsOn],
    })
  }
  ensure(
    equal(base.dockKeys, next.dockKeys) && equal(base.hotseatEntries, next.hotseatEntries),
    'protected'
  )
  if (!equal(base.items, next.items)) {
    const rename = folderRenameDiff(base, next, context)
    if (rename) changes.push(rename)
    else {
      ensure(hint?.capabilityId === 'folder.create', 'conflict')
      return [hint]
    }
  }
  if (!before.length) {
    const old = base.slots ?? [],
      now = next.slots ?? []
    const ids = old.filter((id, i): id is string => !!id && id !== now[i])
    if (ids.length)
      add(
        'layout.arrange',
        'pages',
        ids,
        ids.map(id => [id, old.indexOf(id)]),
        ids.map(id => [id, now.indexOf(id)])
      )
    return changes
  }
  const originalIds = before.map(g => g.id),
    finalIds = after.map(g => g.id)
  const all = before.flatMap(g => g.itemIds),
    result = after.flatMap(g => g.itemIds)
  ensure(equal([...all].sort(), [...result].sort()), 'invalid')
  for (const g of before) {
    const current = after.find(item => item.id === g.id)
    if (!equal(g, current)) {
      ensure(
        context.scope.allowedIds.includes(g.id) && !context.scope.protectedIds.includes(g.id),
        'protected'
      )
      g.itemIds.forEach((id, i) => {
        if (context.scope.protectedIds.includes(id)) ensure(current?.itemIds[i] === id, 'protected')
      })
    }
  }
  const deleted = before.filter(g => !finalIds.includes(g.id))
  if (deleted.length) {
    ensure(hint && ['group.merge', 'group.delete'].includes(hint.capabilityId), 'conflict')
    const touched = [...before, ...after].filter(
      g =>
        !equal(
          before.find(b => b.id === g.id),
          after.find(a => a.id === g.id)
        )
    )
    const changedIds = all.filter(id => owner(before, id)?.id !== owner(after, id)?.id)
    add(
      hint.capabilityId,
      'migration',
      [...touched.map(g => g.id), ...changedIds],
      deleted.map(meta),
      changedIds.map(id => [id, owner(after, id)?.id])
    )
    return changes
  }
  const created = (id: string) => (!originalIds.includes(id) ? [key('group.create', id)] : [])
  for (const [index, g] of after.entries()) {
    const old = before.find(b => b.id === g.id)
    if (!old) add('group.create', g.id, [g.id], null, { ...meta(g), index })
    else if (!equal(meta(g), meta(old))) add('group.edit', g.id, [g.id], meta(old), meta(g))
  }
  const reordered = finalIds.filter(id => originalIds.includes(id))
  if (!equal(reordered, originalIds))
    add('group.reorder', 'order', originalIds, originalIds, reordered)
  for (const id of all) {
    const old = owner(before, id)!,
      now = owner(after, id)!
    if (old.id !== now.id)
      add(
        'group.move',
        id,
        [
          id,
          old.id,
          now.id,
          ...(base.items.filter(i => i.type === 'folder').find(f => `folder:${f.id}` === id)
            ?.children ?? []),
        ],
        [old.id, id, old.itemIds.indexOf(id)],
        [now.id, id, now.itemIds.indexOf(id)],
        created(now.id)
      )
  }
  for (const group of before) {
    const current = after.find(g => g.id === group.id)!
    const old = group.itemIds.filter(id => current.itemIds.includes(id)),
      now = current.itemIds.filter(id => group.itemIds.includes(id))
    const ids = old.filter((id, i) => id !== now[i])
    if (ids.length) {
      const op = context.scope.operations.includes('group.sort') ? 'group.sort' : 'layout.arrange'
      add(
        op,
        group.id,
        [group.id, ...ids],
        ids,
        now.filter(id => ids.includes(id))
      )
    }
  }
  return changes
}

// Replay a strict subset of the previously reviewed net diff against the hydrated
// original. Never reuse an unchecked, whole draft after an item was deselected.
function subset(base: PersistedLayout, draft: PersistedLayout, selected: ActionDiff[]) {
  const next = structuredClone(base),
    groups = next.scrollGroups!,
    all = draft.scrollGroups!
  for (const d of selected) {
    const id = d.targetIds[0],
      target = all.find(g => g.id === id)
    switch (d.capabilityId) {
      case 'group.create':
        ensure(target)
        groups.splice(all.indexOf(target), 0, { ...target, itemIds: [] })
        break
      case 'folder.rename': {
        const folder = next.items
          .filter(i => i.type === 'folder')
          .find(f => `folder:${f.id}` === id)
        ensure(folder)
        folder.name = d.after
        break
      }
      case 'group.edit':
        ensure(target)
        Object.assign(groups.find(g => g.id === id)!, meta(target))
        break
      case 'group.reorder':
        groups.sort((a, b) => all.findIndex(g => g.id === a.id) - all.findIndex(g => g.id === b.id))
        break
      case 'group.move': {
        const source = owner(groups, id)!,
          destination = owner(all, id)!
        source.itemIds = source.itemIds.filter(i => i !== id)
        groups
          .find(g => g.id === destination.id)!
          .itemIds.splice(destination.itemIds.indexOf(id), 0, id)
        break
      }
      case 'layout.arrange':
      case 'group.sort': {
        ensure(target)
        const group = groups.find(g => g.id === id)!,
          members = new Set(d.targetIds.slice(1))
        const sorted = target.itemIds.filter(i => members.has(i))
        group.itemIds = group.itemIds.map(i => (members.has(i) ? sorted.shift()! : i))
        break
      }
      default:
        ensure(false, 'conflict')
    }
  }
  return next
}
export function hydrate(
  inventory: Inventory,
  settings: LayoutDraft['settings'],
  measurement: LayoutDraft['measurement'],
  ref: { planId: string; revision: number }
) {
  const { layout, mode, icons } = inventory
  return unwrap(
    initializeGroupLayout(
      { ...ref, settings, measurement, mode, layoutRevision: layout?.revision ?? 0 },
      { paged: null, scroll: null, [mode]: layout },
      icons,
      i => `#${i + 1}`
    )
  ).preview
}
export function buildLayout(
  input: Build,
  inventory: Inventory,
  staged?: LayoutDraft,
  full?: LayoutDraft
) {
  const { context, settings, measurement, ref, previous, selected } = input
  const base = hydrate(inventory, settings, measurement, ref)
  const source = staged ?? previous
  ensure(source && source.mode === base.mode && equal(source.original, base.original), 'conflict')
  const hint = selected.find(d =>
    ['folder.create', 'group.merge', 'group.delete'].includes(d.capabilityId)
  )
  let draft = structuredClone(source.draft)
  if (
    !staged &&
    full &&
    full.mode === base.mode &&
    full.edits.length === source.edits.length &&
    base.mode === 'scroll' &&
    !hint
  ) {
    const all = summarize(base.draft, full.draft, context, settings)
    if (
      !equal(all.map(d => d.id).sort(), selected.map(d => d.id).sort()) ||
      !equal(full.draft, source.draft)
    )
      draft = subset(base.draft, full.draft, selected)
  }
  if (source.measurement.geometryKey !== measurement.geometryKey) {
    ensure(base.mode === 'scroll' && equal(base.draft.items, draft.items), 'conflict')
    draft = { ...base.draft, scrollGroups: draft.scrollGroups, scrollGroupItemsExplicit: true }
  }
  const actions = summarize(base.draft, draft, context, settings, hint)
  return { original: base.original, mode: base.mode, draft, actions }
}
export function propose(state: GroupSnapshot, context: OperationContext, command: GroupCommand) {
  return unwrap(planGroupChange(state, context, command))
}
