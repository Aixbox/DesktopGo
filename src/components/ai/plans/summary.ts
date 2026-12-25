import { getCurrentLanguage } from '../../../lib/i18n/language'
import { materializeLayoutFromCanonicalPlacements } from '../../icon-grid/domain/canonicalLayout'
import type { PersistedLayout } from '../contracts'
import type { OrganizeSnapshot } from '../organizePlan'

export const summaryMessages = {
  分页: 'Paged',
  侧栏: 'Sidebar',
  文件夹: 'Folder',
  组件: 'Widget',
  分组: 'Group',
  第: '#',
  页: ' page',
  位置: 'Position',
  顺序: 'Order',
  图标: 'Icon',
  空: 'Empty',
  名称已更改: 'Name changed',
  项变更: 'changes',
  另有: 'Plus',
  项未显示: 'not shown',
  已隐藏: 'Hidden',
  分隔符: 'Divider',
  订阅: 'Subscribe',
  大小: 'Size',
  页容量: 'Page size',
  列数: 'Columns',
  图标已更改: 'Icon changed',
} as const
const text = (key: keyof typeof summaryMessages) =>
  getCurrentLanguage() === 'en' ? summaryMessages[key] : key

// Labels are untrusted data. Never fall back to an opaque key, URL, path, or
// launch target. Ordinals distinguish identical, redacted and truncated names.
function label(raw: string) {
  const value = raw.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  if (
    !value ||
    /[\\/]|(?:www\.|\w+@|[\w.-]+\.[a-z]{2,}\b|bearer\s|sk-[\w-]{8}|(?:key|token|secret|password)\s*[:=])/i.test(
      value
    )
  )
    return text('已隐藏')
  const chars = Array.from(value)
  return `「${chars.slice(0, 22).join('')}${chars.length > 22 ? '…' : ''}」`
}
type Entry = { category: string; description: string; value: string }
export function layoutSummary(
  snapshot: OrganizeSnapshot,
  original: PersistedLayout | null,
  draft: PersistedLayout
) {
  const names = new Map(
    snapshot.icons.map((icon, i) => [icon.key, `${text('图标')} ${i + 1} ${label(icon.name)}`])
  )
  const ordinal = (id: string) => {
    if (!names.has(id)) names.set(id, `${text('图标')} ${names.size + 1}`)
    return names.get(id)!
  }
  const groups = new Map<string, number>()
  const folders = new Map<string, number>()
  const empty = text('空')
  const priorNames = new Map(
    original?.items.flatMap(i => (i.type === 'folder' ? [[i.id, i.name] as const] : []))
  )
  const priorGroups = new Map(original?.scrollGroups?.map(g => [g.id, g]))
  const changedLabel = (raw: string, before?: string) => {
    const shown = label(raw)
    return before !== undefined && raw !== before && shown === label(before)
      ? `${shown} (${text('名称已更改')})`
      : shown
  }
  function describe(value: PersistedLayout | null) {
    const entries = new Map<string, Entry>()
    if (!value) return entries
    const layout = materializeLayoutFromCanonicalPlacements(value)
    const itemNames = new Map<string, string>()
    function add(category: string, id: string, description: string, display: string) {
      entries.set(`${category}:${id}`, { category, description, value: display })
    }
    for (const [index, item] of layout.items.entries()) {
      const id = item.type === 'icon' ? item.key : `${item.type}:${item.id}`
      if (item.type === 'folder') {
        if (!folders.has(item.id)) folders.set(item.id, folders.size + 1)
        const title = `${text('文件夹')} ${folders.get(item.id)}`
        const name = changedLabel(item.name, priorNames.get(item.id))
        itemNames.set(id, `${title} ${name}`)
        add('folder', item.id, title, `${name} · ${item.children.length}`)
        item.children.forEach((key, i) =>
          add('child', key, ordinal(key), `${title} ${name} · ${i + 1}`)
        )
      } else if (item.type === 'widget') itemNames.set(id, `${text('组件')} ${label(item.label)}`)
      else itemNames.set(id, ordinal(item.key))
      const name = itemNames.get(id)!
      add('order', String(index), `${text('顺序')} ${index + 1}`, name)
      if (item.type !== 'widget' && item.size) add('size', id, `${name} ${text('大小')}`, item.size)
    }
    const display = (key: string) => itemNames.get(key) ?? ordinal(key)
    layout.dockKeys.forEach((key, i) => {
      if (key) add('dock', String(i), `Dock ${i + 1}`, display(key))
    })
    layout.hotseatEntries?.forEach((entry, i) => {
      if (!entry) return
      const item =
        entry.kind === 'item'
          ? display(entry.id)
          : entry.placeholder === 'divider'
            ? text('分隔符')
            : entry.placeholder === 'subscribe'
              ? text('订阅')
              : 'Dock'
      add('dock', String(i), `Dock ${i + 1}`, item)
    })
    layout.scrollGroups?.forEach((group, i) => {
      if (!groups.has(group.id)) groups.set(group.id, groups.size + 1)
      const prior = priorGroups.get(group.id)
      const name = `${text('分组')} ${groups.get(group.id)} ${changedLabel(group.name, prior?.name)}`
      add(
        'group',
        group.id,
        name,
        `${text('顺序')} ${i + 1} · ${group.itemIds.length} · ${prior && group.icon !== prior.icon ? text('图标已更改') + ' ' : ''}${label(group.icon)}`
      )
      group.itemIds.forEach((id, j) => add('member', id, display(id), `${name} · ${j + 1}`))
    })
    const size = layout.pageSize || Math.max(layout.slots?.length ?? 0, 1)
    layout.slots?.forEach((key, i) => {
      if (key)
        add(
          'position',
          key,
          display(key),
          `${text('第')}${Math.floor(i / size) + 1}${text('页')} · ${text('位置')} ${(i % size) + 1}`
        )
    })
    if (layout.columns) add('grid', 'cols', text('列数'), String(layout.columns))
    if (layout.pageSize) add('grid', 'page', text('页容量'), String(layout.pageSize))
    return entries
  }
  const before = describe(original),
    after = describe(draft)
  const differences = new Map<string, [string, string][]>()
  let count = 0
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id),
      b = after.get(id)
    if (a?.description === b?.description && a?.value === b?.value) continue
    const category = (a ?? b)!.category
    const rows = differences.get(category) ?? []
    count++
    if (rows.length < 10)
      rows.push([
        `${a?.description ?? b!.description}: ${a?.value ?? empty}`,
        `${b?.description ?? a!.description}: ${b?.value ?? empty}`,
      ])
    differences.set(category, rows)
  }
  if (!count) return null
  // Round robin: a large list of position changes cannot push a Dock or group
  // change out of the approval prompt. Keep both sides aligned and bounded.
  const shown: [string, string][] = []
  for (let i = 0; i < 10 && shown.length < 10; i++)
    for (const key of [
      'dock',
      'group',
      'member',
      'position',
      'folder',
      'child',
      'grid',
      'size',
      'order',
    ]) {
      const pair = differences.get(key)?.[i]
      if (pair && shown.length < 10) shown.push(pair)
    }
  const render = (side: 0 | 1) =>
    [
      `${text(snapshot.scope === 'scroll' ? '侧栏' : '分页')} · ${count} ${text('项变更')}`,
      ...shown.map(pair => pair[side]),
      ...(count > shown.length
        ? [`${text('另有')} ${count - shown.length} ${text('项未显示')}`]
        : []),
    ].join('\n')
  return { before: render(0), after: render(1) }
}
