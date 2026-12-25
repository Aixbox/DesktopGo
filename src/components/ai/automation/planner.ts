import { loadVisibleIcons } from '../../../lib/iconLibrary'
import { loadBuiltinIconCategories, loadCategorySnapshot } from '../../../lib/aiIconCategories'
import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import { planGroupChange, type GroupCommand } from '../groups/index'
import { readPreferencePolicy, protectScope, type PreferencePolicy } from '../preferences/index'
import { scanIconAudit } from '../resources/audit/audit'
import { localMatch, type Catalog } from '../web/evidence'
import type { LayoutDraft, OperationContext, PersistedLayout } from '../contracts'
import { blank, safeId, type Trigger } from './schedule'

export const caller = 'desktopgo:automation'
export const session = 'desktopgo-automation-v1'
export const action = 'automation.layout'
export const impacts = (ids: readonly string[]) =>
  ids.map(id => ({ id, topics: ['layout', 'grouping', 'sidebar', 'icons'] as const }))
export interface Snapshot {
  layout: PersistedLayout
  apps: Map<string, string>
  visible: string[]
  invalid: string[]
  policy: PreferencePolicy
  catalog: Catalog
  baseline: string
}
export function protectedPolicy(policy: PreferencePolicy) {
  return (
    protectScope(
      policy,
      { allowedIds: [action], protectedIds: [], operations: [] },
      impacts([action])
    ).protectedIds.length > 0
  )
}
export async function snapshot(groups: readonly string[], signal: AbortSignal): Promise<Snapshot> {
  const [layout, policy, icons, user, builtins] = await Promise.all([
    readLayoutStrict('scroll'),
    readPreferencePolicy(),
    loadVisibleIcons(48),
    loadCategorySnapshot(),
    loadBuiltinIconCategories(),
  ])
  if (!layout?.scrollGroups || !groups.every(id => layout.scrollGroups?.some(g => g.id === id)))
    throw Error('conflict')
  const members = new Set(
    layout.scrollGroups.filter(g => groups.includes(g.id)).flatMap(g => g.itemIds)
  )
  const entries = icons.filter(
    i =>
      members.has(i.id) &&
      safeId(i.id) &&
      !i.hiddenEntry &&
      i.item_type !== 'special' &&
      !layout.dockKeys.includes(i.id)
  )
  const visible = protectedPolicy(policy) ? [] : entries.map(i => i.id)
  const report = await scanIconAudit({ authorizedVisibleIds: visible, signal })
  if (report.status !== 'ok') throw Error(report.status)
  const invalid = report.findings.filter(f => f.kind === 'invalid').map(f => f.id)
  const excluded = new Set(report.findings.map(f => f.id))
  const apps = new Map(
    entries
      .filter(
        i =>
          visible.includes(i.id) &&
          !excluded.has(i.id) &&
          i.name.trim() &&
          (i.item_type === 'executable' ||
            (i.item_type === 'shortcut' && /\.exe$/i.test(i.target_path)))
      )
      .map(i => [i.id, i.name])
  )
  const catalog = {
    categories: layout.scrollGroups.map(g => ({ id: g.id, name: g.name, destinationId: g.id })),
    user,
    builtins,
  }
  // Include private identity fields in a local digest only, never in logs or provider requests.
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      layout,
      policy.revision,
      catalog,
      entries.map(i => [i.id, i.name, i.item_type, i.target_path, i.launch_arguments]),
      [...excluded],
    ])
  )
  const baseline = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b =>
    b.toString(16).padStart(2, '0')
  ).join('')
  signal.throwIfAborted()
  return { layout, apps, visible, invalid, catalog, policy, baseline }
}
export function classification(s: Snapshot, id: string) {
  return localMatch(
    { objectId: id, name: s.apps.get(id) ?? '', visibility: 'unverified' },
    s.catalog
  )
}
export function plan(s: Snapshot, trigger: Trigger) {
  const { grant: g, added, weekly } = trigger
  const report = blank()
  const groups = s.layout.scrollGroups ?? []
  const selected = groups.filter(group => g.groups.includes(group.id))
  if (selected.length !== g.groups.length) throw Error('conflict')
  if (protectedPolicy(s.policy)) return { report, blocked: true }
  if (weekly && g.remind) report.invalid = s.invalid
  const commands: GroupCommand[] = []
  const buckets = new Map<string, string[]>()
  const allowed = new Set([...g.groups, ...s.apps.keys()])
  const fixed = new Set(groups.flatMap(group => group.itemIds).filter(id => !s.apps.has(id)))
  for (const group of selected) {
    // Removing a member before a fixed item would shift the latter. Work from the tail.
    let anchored = false
    for (const id of [...group.itemIds].reverse()) {
      if (!s.apps.has(id)) {
        anchored = true
        continue
      }
      const match = classification(s, id)
      if (!match.known || !match.target) {
        fixed.add(id)
        anchored = true
      }
      if (!added.includes(id) || (!g.group && !g.suggest)) continue
      const to = match.target?.id
      if (!to || !safeId(to)) {
        if (g.suggest && !match.known && !match.deleted) report.unknown.push(id)
        continue
      }
      if (to === group.id) continue
      const suggested = !g.group || !g.groups.includes(to) || anchored
      if (!suggested) buckets.set(to, [id, ...(buckets.get(to) ?? [])])
      if (!suggested || g.suggest) report.moves.push({ id, from: group.id, to, suggested })
    }
  }
  if (buckets.size)
    commands.push({
      id: 'group.plan',
      args: {
        source: 'list',
        groups: [...buckets].map(([targetId, itemIds]) => ({ targetId, itemIds })),
      },
    })
  const context: OperationContext = {
    taskId: crypto.randomUUID(),
    sessionId: session,
    callerId: caller,
    source: 'automation',
    mode: 'auto',
    layoutMode: 'scroll',
    containerId: null,
    selectedIds: [],
    locked: true,
    baseline: s.baseline,
    authorizationVersion: g.issued,
    scope: {
      allowedIds: [...allowed],
      operations: ['group.plan', 'group.sort'],
      protectedIds: [...fixed],
    },
  }
  const original = s.layout
  const measurement = {
    geometryKey: original.geometryKey ?? '',
    columns: original.columns ?? 0,
    rows: Math.ceil((original.pageSize ?? 0) / (original.columns || 1)),
    width: window.innerWidth,
    height: window.innerHeight,
  }
  let preview: LayoutDraft = {
    planId: context.taskId,
    revision: 1,
    layoutRevision: original.revision ?? 0,
    mode: 'scroll',
    original,
    draft: structuredClone(original),
    edits: [],
    measurement,
    settings: { version: 1, revision: 1, baseline: s.baseline, target: {}, diffs: [] },
  }
  const affected = new Set<string>()
  function stage(command: GroupCommand) {
    const change = planGroupChange(
      { preview, currentGroupId: null, reservedGroupIds: [], protectedIds: [...fixed] },
      context,
      command
    )
    if (!change.ok) throw Error(change.reason)
    if (!change.value.diffs.length) return false
    preview = change.value.preview
    change.value.targetIds.forEach(id => affected.add(id))
    return true
  }
  for (const command of commands) stage(command)
  if (weekly && g.sort)
    for (const group of preview.draft.scrollGroups ?? []) {
      if (
        !g.groups.includes(group.id) ||
        group.itemIds.length < 2 ||
        group.itemIds.some(id => fixed.has(id))
      )
        continue
      const itemIds = [...group.itemIds].sort((a, b) =>
        s.apps.get(a)!.localeCompare(s.apps.get(b)!, undefined, { numeric: true })
      )
      if (stage({ id: 'group.sort', args: { groupId: group.id, itemIds } })) {
        report.sorted.push(group.id)
        report.orders.push({ id: group.id, before: [...group.itemIds], after: itemIds })
      }
    }
  if (!affected.size) return { report, blocked: false }
  const targetIds = [...affected]
  context.scope = { operations: [action], allowedIds: targetIds, protectedIds: [] }
  context.selectedIds = targetIds
  const summary = (layout: PersistedLayout) =>
    JSON.stringify(
      layout.scrollGroups
        ?.filter(group => affected.has(group.id))
        .map(group => [
          group.id,
          group.itemIds.flatMap((id, i) => (affected.has(id) ? [[id, i]] : [])),
        ])
    )
  return {
    report,
    blocked: false,
    change: {
      context,
      preview,
      targetIds,
      before: summary(original),
      after: summary(preview.draft),
    },
  }
}
export type Change = NonNullable<ReturnType<typeof plan>['change']>
