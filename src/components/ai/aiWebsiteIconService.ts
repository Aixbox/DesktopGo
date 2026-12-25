import { invoke } from '@tauri-apps/api/core'
import { deriveWebsiteName, normalizeWebsiteUrl } from '../../lib/websiteIcon'
import { getCurrentLanguage } from '../../lib/i18n/language'
import {
  LAYOUT_KEY,
  SCROLL_LAYOUT_KEY,
  parsePersistedLayoutStrict,
} from '../icon-grid/services/layoutStore'
import type { PersistedLayout } from '../icon-grid/model'
import type { AiWebsiteAddition } from '@/lib/aiOrganizeSessions'
import type { DesktopIcon } from '@/types'

export const websiteMessages = {
  '网页地址或名称无效。': 'Invalid website address or name.',
  '网页入口已变更或无法核实，请重新预览。':
    'Website entries changed or could not be verified. Preview again.',
  '网页入口未全部应用，请在图标管理中逐项核对以下序号：':
    'Website changes were incomplete. Check these item numbers in Icon Manager:',
} as const
const message = (key: keyof typeof websiteMessages) =>
  getCurrentLanguage() === 'en' ? websiteMessages[key] : key
export const websiteConflict = () => new Error(message('网页入口已变更或无法核实，请重新预览。'))

function address(value: string) {
  if (typeof value !== 'string' || /[\\\p{Cc}\p{Cf}]/u.test(value)) return ''
  const raw = value.trim()
  if (!/^https?:\/\/[^/?#\s]/i.test(raw) || raw.split(/[/?#]/)[2]?.includes('@')) return ''
  const normalized = normalizeWebsiteUrl(raw)
  if (!normalized) return ''
  const url = new URL(normalized)
  return url.username || url.password ? '' : normalized
}

export function normalizeAddition(addition: AiWebsiteAddition) {
  const url = address(addition.url)
  const name = addition.display_name
  if (!url || typeof name !== 'string' || /[\p{Cc}\p{Cf}]/u.test(name))
    throw new Error(message('网页地址或名称无效。'))
  return { ...addition, url, display_name: name.trim() || deriveWebsiteName(url) }
}
export function findWebsiteIcon(icons: DesktopIcon[], targetUrl: string) {
  const target = address(targetUrl)
  return target
    ? (icons.find(icon => icon.item_type === 'website' && address(icon.target_path) === target) ??
        null)
    : null
}

type ManagedRead =
  | { purpose: 'baseline' }
  | { purpose: 'version'; id: string }
  | { purpose: 'check'; id: string; field: 'websiteAdd' }
interface Library {
  managed_versions: Record<string, string>
  changed: DesktopIcon[]
}
async function read(managedVersions: ManagedRead) {
  const result = await invoke<Library>('get_icons', { iconSize: 64, managedVersions }).catch(
    () => null
  )
  if (
    !result?.managed_versions ||
    typeof result.managed_versions !== 'object' ||
    Array.isArray(result.managed_versions) ||
    !Array.isArray(result.changed)
  )
    throw websiteConflict()
  return result
}
function valid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}
export async function websiteBaseline() {
  const { managed_versions, changed } = await read({ purpose: 'baseline' })
  const version = managed_versions['']
  if (!valid(version) || changed.length || Object.keys(managed_versions).length !== 1)
    throw websiteConflict()
  return version
}
interface Receipt {
  imported_count: number
  duplicate_count: number
  managed_id: string
  managed_version: string
  managed_library: string
}
interface Created {
  index: number
  id: string
  version: string
  url: string
}
async function verify(item: Created) {
  const result = await read({ purpose: 'check', id: item.id, field: 'websiteAdd' })
  if (
    result.managed_versions[item.id] !== item.version ||
    result.changed.length !== 1 ||
    result.changed[0].hiddenEntry ||
    result.changed[0].id !== item.id ||
    result.changed[0].target_path !== item.url
  )
    throw websiteConflict()
}
function references(layout: PersistedLayout | null, id: string) {
  return (
    layout &&
    (layout.items.some(item =>
      item.type === 'icon' ? item.key === id : item.type === 'folder' && item.children.includes(id)
    ) ||
      layout.slots?.includes(id) ||
      layout.dockKeys.includes(id) ||
      layout.hotseatEntries?.some(entry => entry?.kind === 'item' && entry.id === id) ||
      layout.scrollGroups?.some(g => g.itemIds.includes(id)) ||
      layout.placements?.some(p => p.id === id) ||
      layout.coordinates?.some(c => c.id === id))
  )
}

async function rollbackEvidence(scope: 'paged' | 'scroll', id: string) {
  const key = scope === 'paged' ? LAYOUT_KEY : SCROLL_LAYOUT_KEY
  const raw = await invoke<string | null>('get_layout_payload', { key })
  if (!raw || references(parsePersistedLayoutStrict(raw, scope), id)) throw websiteConflict()
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

// No URL lookup, title extraction or remote artwork. The managed native create
// compares the approved library version under the same lock as the mutation.
export function websiteBatch(baseline: string, icons: DesktopIcon[]) {
  const created: Created[] = []
  const known = new Set(icons.map(i => i.id))
  const uncertain = new Set<number>()
  let expected = baseline
  async function current() {
    if ((await websiteBaseline()) !== expected) throw websiteConflict()
  }
  async function create(addition: AiWebsiteAddition, index: number) {
    const { url, display_name: displayName } = normalizeAddition(addition)
    if (!valid(expected)) throw websiteConflict()
    // No await between final preview validation and this guarded command.
    uncertain.add(index)
    const receipt = await invoke<Receipt>('create_icon_entry', {
      aiManaged: true,
      expectedVersion: expected,
      input: {
        displayName,
        targetPath: url,
        origin: 'import',
        moveSourceFile: false,
        launchArguments: '',
        workingDirectory: '',
        customIconPath: '',
        websiteIconBase64: '',
        generatedIconBase64: '',
        iconSource: 'target',
        iconColor: 'none',
        iconText: '',
        iconTextColor: '',
      },
    }).catch(() => null)
    if (receipt?.imported_count === 0 && receipt.duplicate_count === 1) {
      // Never infer ownership from a URL match or remove the existing row.
      uncertain.delete(index)
      throw websiteConflict()
    }
    if (receipt?.imported_count !== 1 || receipt.duplicate_count !== 0) throw websiteConflict()
    const { managed_id: id, managed_library: library, managed_version: version } = receipt
    if (
      typeof id !== 'string' ||
      !id.trim() ||
      known.has(id) ||
      !valid(library) ||
      library === expected ||
      !valid(version)
    )
      throw websiteConflict()
    const item = { index, id, version, url }
    await verify(item)
    known.add(id)
    created.push(item)
    uncertain.delete(index)
    expected = library
    await current()
    // The 'check' projection intentionally only includes id and target_path.
    // Use the approved local label for the ephemeral layout snapshot.
    return {
      id,
      name: displayName,
      target_path: url,
      path: '',
      item_type: 'website',
      origin: 'import',
      icon_base64: '',
    } satisfies DesktopIcon
  }
  async function rollback() {
    for (const item of [...created].reverse()) {
      try {
        await verify(item)
        const rollbackLayouts = await Promise.all([
          rollbackEvidence('paged', item.id),
          rollbackEvidence('scroll', item.id),
        ])
        const count = await invoke<number>('delete_icons', {
          aiManaged: true,
          expectedVersion: item.version,
          rollbackLayouts,
          targets: [{ id: item.id }],
          preserveSourceFiles: true,
        })
        if (count !== 1) throw websiteConflict()
        const after = await read({ purpose: 'version', id: item.id })
        if (Object.keys(after.managed_versions).length || after.changed.length)
          throw websiteConflict()
      } catch {
        uncertain.add(item.index)
      }
    }
    if (uncertain.size)
      throw new Error(
        `${message('网页入口未全部应用，请在图标管理中逐项核对以下序号：')} ${[...uncertain].sort((a, b) => a - b).join(', ')}`
      )
  }
  return { create, current, rollback }
}
