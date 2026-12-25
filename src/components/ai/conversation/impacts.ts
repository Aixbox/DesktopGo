import type { WebPanel } from './controller'
import { checkScope } from '../contracts/index'
import type { ChangePlan, PersistedLayout, SettingKey } from '../contracts/index'
import type { PlanRecord } from '../plans/journal'
import { ensure } from '../plans/journal'
import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import { changedLayoutImpacts } from '../preferences/layoutImpacts'
import {
  type PreferenceImpact,
  type PreferenceTopic,
  type PreferencePolicy,
  checkPreferenceWrite,
} from '../preferences/index'
import { describeSetting } from '../settings/index'
import { desktopEntries } from '../resources/entries/service'
import { entryKinds, entryInfo } from '../resources/entries/catalog'
import { actions as libraryActions } from '../resources/library/model'
import { pinnedIds } from './inventory'

export const protectedTopic = (policy: PreferencePolicy, topic: PreferenceTopic) =>
  policy.entries.some(r => !r.paused && r.choice === 'protect' && r.topic === topic)
export function settingImpact(key: SettingKey): PreferenceImpact {
  const { category } = describeSetting(key)
  const topics: PreferenceTopic[] = ['settings']
  if (category === 'theme' || category === 'wallpaper') topics.push('theme')
  if (category === 'icons' || key === 'iconManagerViewMode' || key === 'showHiddenIconsEntry')
    topics.push('icons')
  if (category === 'grid') topics.push('layout')
  if (key === 'dockEnabled') topics.push('dock')
  if (key === 'launchpadGridViewMode') topics.push('sidebar')
  if (key === 'searchShortcut' || key === 'fileDialogSearchEnabled') topics.push('search')
  return { id: key, topics }
}
export function layoutIndex(layout: PersistedLayout | null) {
  const index = new Map<string, Set<PreferenceTopic>>()
  function add(id: string, ...topics: PreferenceTopic[]) {
    const key = id.replace(/^(desktop|customapp):/, '')
    const existing = index.get(key) ?? new Set<PreferenceTopic>(['layout'])
    for (const topic of topics) existing.add(topic)
    index.set(key, existing)
  }
  for (const group of layout?.scrollGroups ?? []) add(group.id, 'grouping', 'sidebar')
  for (const item of layout?.items ?? []) {
    if (item.type === 'widget') add(`widget:${item.id}`, 'widgets')
    else if (item.type === 'icon') add(item.key, 'icons')
    else {
      add(`folder:${item.id}`, 'folders', 'grouping')
      for (const child of item.children) add(child, 'folders', 'grouping', 'icons')
    }
  }
  for (const id of pinnedIds(layout)) add(id, 'dock')
  return index
}
// Removing an icon can detach it from a folder, sidebar and/or Dock in either mode.
// Never infer that from the spelling of a caller-supplied ID.
export async function entryImpacts(id: string) {
  const impacts: PreferenceImpact[] = [{ id, topics: ['icons'] }]
  for (const mode of ['paged', 'scroll'] as const) {
    const layout = await readLayoutStrict(mode)
    if (!layout) continue
    const matches = (key: string) => key.replace(/^(desktop|customapp):/, '') === id
    const folder = layout.items.find(i => i.type === 'folder' && i.children.some(matches))
    const unit = folder?.type === 'folder' ? `folder:${folder.id}` : id
    const group = layout.scrollGroups?.find(g => g.itemIds.some(k => k === unit || matches(k)))
    if (group) impacts.push({ id: group.id, topics: ['layout', 'grouping', 'sidebar', 'icons'] })
    if (folder) impacts.push({ id: unit, topics: ['layout', 'folders', 'grouping', 'icons'] })
    if (pinnedIds(layout).some(k => k === id || k === unit))
      impacts.push({ id: unit, topics: ['layout', 'dock', 'icons'] })
    if (layout.items.some(i => i.type === 'icon' && matches(i.key)))
      impacts.push({ id, topics: ['layout', 'icons'] })
  }
  return impacts
}
export async function planImpacts(plan: ChangePlan, row: PlanRecord) {
  const impacts: PreferenceImpact[] = []
  const selected = plan.diffs.filter(d => plan.selectedDiffIds.includes(d.id))
  const layout = selected.filter(d => row.layoutIds.includes(d.id))
  if (layout.length) {
    ensure(row.preview, 'missing')
    impacts.push(...changedLayoutImpacts(row.preview))
    for (const d of layout)
      if (d.kind === 'action')
        for (const id of d.targetIds) impacts.push({ id, topics: ['layout'] })
  }
  for (const d of selected) {
    if (d.kind === 'setting') {
      impacts.push(settingImpact(d.key))
      continue
    }
    if (layout.includes(d)) continue
    const op = d.capabilityId
    let topic: PreferenceTopic
    if (op === 'search.save' || op === 'search.open') {
      for (const id of d.targetIds)
        impacts.push({ id, topics: op === 'search.save' ? ['settings', 'search'] : ['search'] })
      continue
    }
    if (op === 'resources.categories.edit') topic = 'categories'
    else if (op === 'resources.visibility.edit' || entryKinds.some(k => entryInfo(k).id === op))
      topic = 'icons'
    else if (libraryActions.some(k => k === op && k !== 'library.apply')) topic = 'layout'
    else {
      impacts.push({ id: d.id, topics: [] })
      continue
    }
    for (const id of d.targetIds) impacts.push({ id, topics: [topic] })
    if (op === 'entry.remove' || op === 'resources.visibility.edit')
      impacts.push(...(await entryImpacts(d.targetIds[0])))
    if (op === 'entry.import' || op === 'entry.websiteAdd') {
      // A2 placement uses the created ID; the selection handle is not the ID to remove on undo.
      impacts.push({ id: d.id, topics: ['layout', 'icons'] })
      if (plan.state === 'applied') {
        const ref = `entry-undo:${d.id}`
        ensure(
          row.receipts.some(r => r.ref === ref),
          'missing'
        )
        const receipt = await desktopEntries.receipt(ref)
        ensure(
          receipt &&
            receipt.planId === plan.planId &&
            receipt.revision === plan.revision &&
            receipt.caller === plan.context.callerId &&
            receipt.diff.id === d.id &&
            receipt.id,
          'conflict'
        )
        impacts.push(...(await entryImpacts(receipt.id)))
      }
    }
  }
  return impacts
}
export async function rememberGuard(
  panel: WebPanel,
  name: string,
  category: { id: string; name: string },
  fresh: () => Promise<boolean>
) {
  const { context, signal } = panel.request
  const evidence = panel.task.evidence().find(row => row.product === name)
  ensure(
    context.mode === 'collaborate' &&
      evidence?.objectIds.length &&
      panel.categories.some(c => c.id === category.id && c.name === category.name),
    'denied'
  )
  ensure(
    checkScope(context.scope, 'web.lookup', evidence.objectIds).ok &&
      panel.task.live() &&
      (await fresh()),
    'conflict'
  )
  const check = await checkPreferenceWrite(
    Number(context.baseline.split(':')[0]),
    evidence.objectIds.map(id => ({ id, topics: ['categories'] }))
  )
  ensure(check.ok && panel.task.live() && !signal.aborted, 'conflict')
}
export async function checkOriginal(revision: number, live: () => boolean) {
  const result = await checkPreferenceWrite(revision, [settingImpact('launchpadBackgroundImage')])
  ensure(result.ok && live(), 'protected')
}
