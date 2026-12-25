import { invoke } from '@tauri-apps/api/core'
import { HIDDEN_ENTRY, HIDDEN_PATH } from '../../../../lib/hiddenIcons'
import type { DesktopIcon, IconManagerItem, InvalidIconEntry } from '../../../../types'

export const iconAuditCapability = {
  id: 'resources.icons.audit',
  version: 1,
  requirement: 'RES-01',
  risk: 'L0',
  purpose: 'inspect_visible_icon_targets_and_duplicates',
  objects: ['visibleIcon'],
  requires: ['authorizedVisibleIds', 'signal'],
  unavailable: ['invalid_request', 'cancelled', 'stale', 'unavailable'],
  commands: ['get_icon_manager_items', 'scan_invalid_icons'],
  writes: false,
  network: false,
  preview: false,
  undo: false,
  maxPageSize: 100,
} as const

type Icon = DesktopIcon | IconManagerItem
export type AuditFinding = { id: string } & (
  | { kind: 'invalid'; reason: 'entry_missing' | 'target_missing'; next: 'check_location' }
  | {
      kind: 'unknown'
      reason: 'target_unresolved' | 'special' | 'web_unverified'
      next: 'review_manually'
    }
  | {
      kind: 'suspected_duplicate'
      reason: 'same_launch' | 'same_url'
      groupId: string
      next: 'compare_entries'
    }
)
export type AuditFailure = { status: 'invalid_request' | 'cancelled' | 'stale' | 'unavailable' }
export type AuditReport =
  | AuditFailure
  | { status: 'ok'; checked: number; findings: readonly AuditFinding[] }

function validScope(ids: readonly string[]) {
  return (
    Array.isArray(ids) &&
    new Set(ids).size === ids.length &&
    [...ids].every(
      id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && id !== HIDDEN_ENTRY
    )
  )
}

function visible(icon: Icon, allowed: ReadonlySet<string>) {
  return (
    allowed.has(icon.id) &&
    !icon.hiddenEntry &&
    icon.path !== HIDDEN_PATH &&
    (!('hidden' in icon) || icon.hidden === false)
  )
}

// Keep arguments byte-for-byte distinct. Compare only drive-qualified paths;
// do not expand environment variables, resolve links or interpret shell syntax.
function localKey(path: string) {
  if (
    !/^[a-z]:[\\/]/i.test(path) ||
    /[:*?"<>|]/.test(path.slice(2)) ||
    path.split(/[\\/]/).some(part => part === '..' || part === '.')
  )
    return null
  return path.replace(/\\/g, '/').replace(/[A-Z]/g, value => value.toLowerCase())
}

function webKey(target: string) {
  if (!/^https?:\/\//i.test(target) || /[\s\\]/.test(target)) return null
  try {
    const url = new URL(target)
    if (!url.hostname || url.username || url.password) return null
    // Preserve path case, query, fragment and escaping. Do not merge different addresses.
    return target
  } catch {
    return null
  }
}

function compare(icon: Icon) {
  const target = icon.target_path
  if (icon.item_type === 'special' || !target || typeof target !== 'string') return null
  const web = webKey(target)
  if (!web && icon.item_type === 'website') return null
  // A direct .lnk can retain launch options embedded in the source rather
  // than recorded in the library. Never infer equivalence by resolving it.
  if (!web && icon.is_direct_shortcut && /\.lnk$/i.test(icon.path)) return null
  const path = web ?? localKey(target)
  const directory = icon.working_directory ? localKey(icon.working_directory) : ''
  if (
    !path ||
    directory === null ||
    (icon.item_type === 'shortcut' && !web && /\.(lnk|url)$/i.test(path))
  )
    return null
  return { key: JSON.stringify([path, icon.launch_arguments ?? '', directory]), web: Boolean(web) }
}

/** For an already completed, trusted local scan only. No raw fields cross this boundary. */
export function analyzeIconAudit(
  icons: readonly Icon[],
  invalid: readonly InvalidIconEntry[],
  authorizedVisibleIds: readonly string[]
): AuditReport {
  if (!validScope(authorizedVisibleIds)) return { status: 'invalid_request' }
  const allowed = new Set(authorizedVisibleIds)
  const rows = icons.filter(icon => visible(icon, allowed))
  const seen = new Set(rows.map(icon => icon.id))
  if (rows.length !== seen.size) return { status: 'stale' }
  const reasons = new Map<string, InvalidIconEntry['reason']>()
  for (const row of invalid) {
    if (!seen.has(row.id) || row.hidden === true) continue
    if (
      row.hidden !== false ||
      reasons.has(row.id) ||
      !['entry_missing', 'target_missing', 'target_unresolved'].includes(row.reason)
    )
      return { status: 'unavailable' }
    reasons.set(row.id, row.reason)
  }
  const findings: AuditFinding[] = []
  const groups = new Map<string, { ids: string[]; web: boolean }>()
  for (const icon of rows) {
    const { id } = icon
    const reason = reasons.get(id)
    if (reason === 'entry_missing' || reason === 'target_missing') {
      findings.push({ id, kind: 'invalid', reason, next: 'check_location' })
      continue
    }
    const identity = compare(icon)
    if (reason || !identity) {
      findings.push({
        id,
        kind: 'unknown',
        reason: icon.item_type === 'special' ? 'special' : 'target_unresolved',
        next: 'review_manually',
      })
      continue
    }
    if (identity.web)
      findings.push({ id, kind: 'unknown', reason: 'web_unverified', next: 'review_manually' })
    const group = groups.get(identity.key) ?? { ids: [], web: identity.web }
    group.ids.push(id)
    groups.set(identity.key, group)
  }
  for (const { ids, web } of groups.values()) {
    if (ids.length < 2) continue
    for (const id of ids)
      findings.push({
        id,
        kind: 'suspected_duplicate',
        groupId: ids[0],
        reason: web ? 'same_url' : 'same_launch',
        next: 'compare_entries',
      })
  }
  return { status: 'ok', checked: rows.length, findings }
}

export function pageIconAudit(report: AuditReport, offset = 0, limit = 20) {
  if (report.status !== 'ok') return report
  const total = report.findings.length
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > total ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > iconAuditCapability.maxPageSize
  )
    return { status: 'invalid_request' } as const
  return {
    status: 'ok',
    checked: report.checked,
    total,
    offset,
    findings: report.findings.slice(offset, offset + limit),
    nextOffset: offset + limit < total ? offset + limit : null,
  } as const
}

function snapshot(rows: IconManagerItem[], ids: string[]) {
  const allowed = new Set(ids)
  if (
    !Array.isArray(rows) ||
    rows.length !== ids.length ||
    new Set(rows.map(row => row.id)).size !== ids.length ||
    rows.some(
      row =>
        row.hidden !== false ||
        !visible(row, allowed) ||
        ![row.path, row.target_path, row.launch_arguments, row.working_directory].every(
          value => typeof value === 'string'
        ) ||
        !['shortcut', 'file', 'folder', 'executable', 'special', 'website'].includes(row.item_type)
    )
  )
    return null
  return JSON.stringify(
    rows.map(row => [
      row.id,
      row.item_type,
      row.is_direct_shortcut,
      row.path,
      row.target_path,
      row.launch_arguments,
      row.working_directory,
    ])
  )
}

/** The host supplies a fresh authorization intersection, NOT a model argument.
 * Abort on revocation, library invalidation, user cancellation or session close.
 * Discard pages on these events; this report is never a mutation authorization. */
export async function scanIconAudit({
  authorizedVisibleIds,
  signal,
}: {
  authorizedVisibleIds: readonly string[]
  signal: AbortSignal
}): Promise<AuditReport> {
  if (!signal || !validScope(authorizedVisibleIds)) return { status: 'invalid_request' }
  if (signal.aborted) return { status: 'cancelled' }
  const auditIds = [...authorizedVisibleIds]
  if (!auditIds.length) return { status: 'ok', checked: 0, findings: [] }
  let stop!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(new Error('cancelled'))
  })
  signal.addEventListener('abort', stop, { once: true })
  const read = () =>
    Promise.race([
      invoke<IconManagerItem[]>('get_icon_manager_items', { iconSize: 48, auditIds }),
      cancelled,
    ])
  try {
    const rows = await read()
    if (signal.aborted) return { status: 'cancelled' }
    const before = snapshot(rows, auditIds)
    if (!before) return { status: 'stale' }
    const invalid: InvalidIconEntry[] = []
    // A native call already in flight cannot be recalled. Stop scheduling batches
    // immediately and never publish its late result.
    for (let start = 0; start < auditIds.length; start += 100) {
      const batch = auditIds.slice(start, start + 100)
      const result = await Promise.race([
        invoke<InvalidIconEntry[]>('scan_invalid_icons', { auditIds: batch }),
        cancelled,
      ])
      if (signal.aborted) return { status: 'cancelled' }
      if (
        !Array.isArray(result) ||
        result.some(row => !batch.includes(row.id) || row.hidden !== false)
      )
        return { status: 'unavailable' }
      invalid.push(...result)
    }
    const after = await read()
    if (signal.aborted) return { status: 'cancelled' }
    if (before !== snapshot(after, auditIds)) return { status: 'stale' }
    return analyzeIconAudit(rows, invalid, auditIds)
  } catch {
    return { status: signal.aborted ? 'cancelled' : 'unavailable' }
  } finally {
    signal.removeEventListener('abort', stop)
  }
}
