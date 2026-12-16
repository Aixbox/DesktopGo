import type { AiGroup, AiIconInput } from '../../lib/aiOrganize'
import type { PersistedLayout } from '../icon-grid/model'

export interface OrganizeSnapshot {
  previewId?: string
  previewRevision?: number
  layout?: PersistedLayout
  websites?: import('../../lib/aiOrganizeSessions').AiWebsiteAddition[]
  preferences?: string
  websiteKeys?: Record<string, string>
  version: string
  scope: 'paged' | 'scroll'
  icons: Array<AiIconInput & { folder?: string; category?: string }>
  dock: Array<string | null>
  dockEnabled?: boolean
}

export function validateGroups(
  value: unknown,
  icons: AiIconInput[],
  allowAdditions = false
): AiGroup[] {
  if (!Array.isArray(value) || !value.length) throw new Error('Expected a non-empty groups array')
  const known = new Set(icons.map(icon => icon.key))
  const assigned = new Set<string>()
  return value.map(group => {
    const name = typeof group?.folder_name === 'string' ? group.folder_name.trim() : ''
    if (!name || name.length > 80) throw new Error('Expected a folder_name of 1–80 characters')
    const size = group.folder_size
    if (size !== undefined && !['1x1', '2x1', '1x2', '2x2'].includes(size)) {
      throw new Error(`Invalid folder_size for ${name}`)
    }
    if (!Array.isArray(group.icon_keys) || group.icon_keys.length < (allowAdditions ? 1 : 2)) {
      throw new Error(
        `${name} must have at least ${allowAdditions ? 'one icon key' : 'two icon keys'}`
      )
    }
    for (const key of group.icon_keys) {
      if (!known.has(key)) throw new Error(`Unknown icon: ${key}`)
      if (assigned.has(key)) throw new Error(`Duplicate icon: ${key}`)
      assigned.add(key)
    }
    return { folder_name: name, icon_keys: [...group.icon_keys], folder_size: size }
  })
}

export function listIcons(snapshot: OrganizeSnapshot, cursor = 0, limit = 100) {
  if (
    !Number.isSafeInteger(cursor) ||
    cursor < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 200
  ) {
    throw new Error('Invalid cursor or limit')
  }
  const total = snapshot.icons.length
  return {
    version: snapshot.version,
    scope: snapshot.scope,
    icons: snapshot.icons.slice(cursor, cursor + limit),
    total,
    nextCursor: cursor + limit < total ? cursor + limit : null,
  }
}

export function requireVersion(snapshot: OrganizeSnapshot, expected: unknown) {
  if (snapshot.version !== expected) throw new Error('布局或图标已变更，请重新获取图标并预览。')
}

interface Plan {
  version: string
  groups: AiGroup[]
  baseline: PersistedLayout | null
  expires: number
  appliedVersion?: string
}

export function createPlanStore() {
  const plans = new Map<string, Plan>()
  return {
    preview(snapshot: OrganizeSnapshot, groups: AiGroup[], baseline: PersistedLayout | null) {
      for (const [id, plan] of plans) {
        if (plan.expires <= Date.now()) plans.delete(id)
      }
      if (plans.size >= 32) throw new Error('Too many pending plans. Try again later.')
      const id = crypto.randomUUID()
      plans.set(id, { version: snapshot.version, groups, baseline, expires: Date.now() + 900_000 })
      return id
    },
    resolve(id: string, snapshot: OrganizeSnapshot, restore: boolean) {
      const plan = plans.get(id)
      if (!plan || plan.expires <= Date.now()) throw new Error('Unknown or expired plan')
      if (restore !== Boolean(plan.appliedVersion)) throw new Error('Invalid plan state')
      requireVersion(snapshot, restore ? plan.appliedVersion : plan.version)
      return plan
    },
    remove: (id: string) => plans.delete(id),
  }
}
