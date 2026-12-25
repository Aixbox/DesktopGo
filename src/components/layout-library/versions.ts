import type { PersistedLayout } from '../icon-grid/model'
import { removeLayoutIcon } from '../icon-grid/domain/removeLayoutIcon'
import { parsePersistedLayoutStrict, readLayoutPayload } from '../icon-grid/services/layoutStore'
import {
  getLayoutVersion,
  saveLayoutVersion,
  type LayoutLibraryScope,
  type LayoutVersionMeta,
} from './layoutLibrary'
import { libraryText as t } from './messages'

export function assertCurrent(value: unknown): asserts value {
  if (!value) throw new Error(t('已更改或不可用，请重新预览。'))
}

export async function readVersion(scope: LayoutLibraryScope, version: LayoutVersionMeta) {
  const detail = await getLayoutVersion(version.id)
  assertCurrent(
    detail &&
      detail.id === version.id &&
      detail.scope === scope &&
      version.scope === scope &&
      detail.kind === version.kind &&
      detail.revision === version.revision &&
      detail.createdAt === version.createdAt
  )
  const layout = parsePersistedLayoutStrict(detail.payload, scope)
  assertCurrent(scope === 'scroll' || !layout.scrollGroups?.length)
  return { detail, layout }
}

export async function saveNamed(
  scope: LayoutLibraryScope,
  name: string,
  source?: LayoutVersionMeta,
  expectedPayload?: string,
  beforeWrite?: () => Promise<void>
) {
  const payload = source
    ? (await readVersion(scope, source)).detail.payload
    : await readLayoutPayload(scope)
  assertCurrent(
    payload &&
      (expectedPayload === undefined || payload === expectedPayload) &&
      name.trim() &&
      [...name.trim()].length <= 40
  )
  const parsed = parsePersistedLayoutStrict(payload, scope)
  assertCurrent(scope === 'scroll' || !parsed.scrollGroups?.length)
  if (beforeWrite) await beforeWrite()
  try {
    return await saveLayoutVersion({
      scope,
      kind: 'saved',
      name: name.trim(),
      payload,
      source: source
        ? { kind: 'version', id: source.id, revision: source.revision }
        : { kind: 'current' },
    })
  } catch (error) {
    if (String(error).includes('Saved layout limit reached'))
      throw new Error(t('已保存布局达到上限，请先删除不需要的版本。'))
    throw error
  }
}

const key = (id: string) => id.replace(/^(desktop|customapp):/, '')
export function iconIds(layout: PersistedLayout | null) {
  return (layout?.items ?? [])
    .flatMap(item =>
      item.type === 'icon' ? [item.key] : item.type === 'folder' ? item.children : []
    )
    .map(key)
}
export function adaptVersion(layout: PersistedLayout, catalog: readonly string[]) {
  const available = new Set(catalog)
  const stored = new Set(iconIds(layout))
  const missing = [...stored].filter(id => !available.has(id))
  const retained = [...available].filter(id => !stored.has(id))
  const draft = missing.reduce(removeLayoutIcon, layout)
  return { draft, missing, retained }
}

function positions(layout: PersistedLayout | null) {
  const result = new Map<string, string>()
  if (!layout) return result
  const positions = new Map<string, string>()
  layout.slots?.forEach((id, i) => {
    if (id) positions.set(key(id), `grid:${i}`)
  })
  layout.scrollGroups?.forEach(group =>
    group.itemIds.forEach((id, i) => positions.set(key(id), `${group.id}:${i}`))
  )
  layout.dockKeys.forEach((id, i) => {
    if (id) positions.set(key(id), `dock:${i}`)
  })
  layout.items.forEach((item, i) => {
    const id = item.type === 'icon' ? key(item.key) : `${item.type}:${item.id}`
    const place = positions.get(id) ?? `item:${i}`
    if (item.type === 'folder')
      item.children.forEach((child, j) => result.set(key(child), `${place}:${id}:${j}`))
    else
      result.set(
        id,
        `${place}:${item.type === 'icon' ? (item.size ?? '1x1') : `${item.spanX}x${item.spanY}`}`
      )
  })
  return result
}
export function compareLayouts(before: PersistedLayout | null, after: PersistedLayout) {
  const a = positions(before),
    b = positions(after)
  const folders = (layout: PersistedLayout | null) =>
    layout?.items.filter(i => i.type === 'folder') ?? []
  const changed = (left: { id: string }[], right: { id: string }[]) => {
    const entries = new Map(left.map((item, i) => [item.id, JSON.stringify([i, item])]))
    return (
      right.filter((item, i) => entries.get(item.id) !== JSON.stringify([i, item])).length +
      left.filter(item => !right.some(r => r.id === item.id)).length
    )
  }
  return {
    added: [...b.keys()].filter(id => !a.has(id)).length,
    removed: [...a.keys()].filter(id => !b.has(id)).length,
    moved: [...a.keys()].filter(id => b.has(id) && a.get(id) !== b.get(id)).length,
    folders: changed(folders(before), folders(after)),
    groups: changed(before?.scrollGroups ?? [], after.scrollGroups ?? []),
    reflow:
      before?.geometryKey !== after.geometryKey ||
      before?.columns !== after.columns ||
      before?.pageSize !== after.pageSize,
  }
}
export function comparisonText(diff: ReturnType<typeof compareLayouts>) {
  return [
    `${t('新增')} ${diff.added}`,
    `${t('移除')} ${diff.removed}`,
    `${t('位置或分组变化')} ${diff.moved}`,
    `${t('文件夹变化')} ${diff.folders}`,
    `${t('侧栏变化')} ${diff.groups}`,
    diff.reflow ? t('容量变化，将按当前网格重排') : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function impactText(
  saved: PersistedLayout,
  current: PersistedLayout | null,
  draft: PersistedLayout
) {
  const { missing, retained } = adaptVersion(saved, iconIds(draft))
  const delta = compareLayouts(current, draft)
  delta.reflow = compareLayouts(saved, draft).reflow
  const size = (layout: PersistedLayout) =>
    layout.columns && layout.pageSize
      ? `${layout.columns} × ${layout.pageSize / layout.columns}`
      : t('未知')
  return [
    `${t('缺失跳过')} ${missing.length} · ${t('新增保留')} ${retained.length}`,
    comparisonText(delta),
    delta.reflow ? `${size(saved)} → ${size(draft)}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}
