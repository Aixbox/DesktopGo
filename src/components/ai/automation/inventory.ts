import { invoke } from '@tauri-apps/api/core'
import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import { readPreferencePolicy, protectScope, type PreferencePolicy } from '../preferences/index'
import type { PersistedLayout } from '../contracts'
import { safeId, type State } from './schedule'

export const action = 'automation.layout'
export const impacts = (ids: readonly string[]) =>
  ids.map(id => ({ id, topics: ['layout', 'grouping', 'sidebar', 'icons'] as const }))
export function protectedPolicy(policy: PreferencePolicy) {
  return (
    protectScope(
      policy,
      { allowedIds: [action], protectedIds: [], operations: [] },
      impacts([action])
    ).protectedIds.length > 0
  )
}
export type Gate = () => boolean
export function check(signal: AbortSignal, live: Gate) {
  signal.throwIfAborted()
  if (!live()) throw Error('cancelled')
}
const iconId = (id: string) =>
  safeId(id) && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && id !== 'desktopgo-hidden-icons'
export function members(layout: PersistedLayout, groups: readonly string[]) {
  if (
    !groups.length ||
    !groups.every(id => safeId(id) && layout.scrollGroups?.some(g => g.id === id))
  )
    throw Error('conflict')
  const direct = new Set(layout.items.flatMap(i => (i.type === 'icon' ? [i.key] : [])))
  return layout
    .scrollGroups!.filter(g => groups.includes(g.id))
    .flatMap(g => g.itemIds)
    .filter(id => iconId(id) && direct.has(id) && !layout.dockKeys.includes(id))
}
export interface Member {
  id: string
  name: string
  application: boolean
  revision: string
}
export async function project(ids: string[], signal: AbortSignal, live: Gate): Promise<Member[]> {
  check(signal, live)
  if (!ids.length) return []
  const allowed = new Set(ids)
  if (allowed.size !== ids.length || !ids.every(iconId)) throw Error('invalid')
  const rows = await invoke<Member[]>('automation_icons', { scope: { kind: 'members', ids } })
  check(signal, live)
  if (
    !Array.isArray(rows) ||
    rows.some(
      r =>
        !allowed.delete(r.id) ||
        typeof r.name !== 'string' ||
        typeof r.application !== 'boolean' ||
        !r.revision
    )
  )
    throw Error('invalid')
  return rows
}
export async function scope(groups: readonly string[], signal: AbortSignal, live: Gate) {
  check(signal, live)
  const policy = await readPreferencePolicy()
  check(signal, live)
  if (protectedPolicy(policy)) return null
  const layout = await readLayoutStrict('scroll')
  check(signal, live)
  if (!layout) throw Error('conflict')
  return { policy, layout, ids: members(layout, groups) }
}
/** Only IDs, never labels or probes outside the selected members. */
export async function initialIds(groups: readonly string[], signal: AbortSignal, live: Gate) {
  if (!(await scope(groups, signal, live))) throw Error('protected')
  check(signal, live)
  const ids = await invoke<string[]>('automation_icons', { scope: { kind: 'baseline' } })
  check(signal, live)
  if (!Array.isArray(ids) || !ids.every(iconId) || ids.length !== new Set(ids).size)
    throw Error('invalid')
  return ids
}
export async function inventory(
  groups: readonly string[],
  known: Set<string>,
  signal: AbortSignal,
  live: Gate
) {
  const selected = await scope(groups, signal, live)
  if (!selected) return { added: [], baseline: [] }
  const pending = selected.ids.filter(id => !known.has(id))
  const rows = await project(pending, signal, live)
  const added = rows.filter(i => i.application && i.name.trim()).map(i => i.id)
  // A manual move from another group, Dock or folder must not become an import.
  // Keep only stable IDs for deduplication; these never enter triggers or activity.
  const baseline = selected.layout.items
    .flatMap(i => (i.type === 'icon' ? [i.key] : i.type === 'folder' ? i.children : []))
    .filter(id => iconId(id) && !known.has(id) && !added.includes(id))
  return { added, baseline }
}
export async function managerData(state: State, signal: AbortSignal, live: Gate) {
  signal.throwIfAborted()
  const layout = await readLayoutStrict('scroll')
  signal.throwIfAborted()
  const groups = layout?.scrollGroups?.filter(g => safeId(g.id)) ?? []
  const names = new Map(groups.map(g => [g.id, g.name]))
  const g = state.grant
  if (!g || !layout || !live()) return { groups, names }
  const history = new Set(
    state.history
      .filter(e => e.token === g.token)
      .flatMap(e => [
        ...e.moves.map(m => m.id),
        ...e.orders.flatMap(o => o.after),
        ...e.invalid,
        ...e.unknown,
      ])
  )
  if (!history.size || protectedPolicy(await readPreferencePolicy())) return { groups, names }
  const ids = members(layout, g.groups).filter(id => history.has(id))
  const rows = await project(ids, signal, live)
  for (const row of rows) names.set(row.id, row.name)
  return { groups, names }
}
