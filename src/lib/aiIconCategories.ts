import { invoke } from '@tauri-apps/api/core'

export interface AiIconCategoryEntry {
  name: string
  category: string
}

/** 用户自定义层的 KV 存储键；与后端 icon_categories 模块保持一致。 */
const AI_ICON_CATEGORIES_KEY = 'desktopgo.ai.icon-categories.v1'

/** 用户层的完整状态：自定义/覆盖条目 + 被删除的内置条目名（墓碑）。 */
export interface AiIconCategoryState {
  /** Present on persisted reads, including structured clones passed through W06. */
  revision?: number
  entries: AiIconCategoryEntry[]
  deletedBuiltinNames: string[]
}

/** 合并内置表与用户层后的展示行。uid 用于 React 稳定 key。 */
export type AiIconCategoryRow = AiIconCategoryEntry & {
  origin: 'builtin' | 'custom'
  modified: boolean
  deleted: boolean
  uid: string
}

export interface CategorySnapshot extends AiIconCategoryState {
  revision: number
  /** Opaque CAS acknowledgement. Never a user name, icon ID or access token. */
  lastChange?: string
  /** Explicit labels survive even when they contain no rules. */
  labels: string[]
}

export async function loadCategorySnapshot(): Promise<CategorySnapshot> {
  const raw = await invoke<string | null>('get_layout_payload', { key: AI_ICON_CATEGORIES_KEY })
  if (raw === null) return { entries: [], deletedBuiltinNames: [], labels: [], revision: 0 }
  const parsed = JSON.parse(raw) as {
    revision?: number
    lastChange?: string
    labels?: unknown
    entries?: unknown
    deletedBuiltinNames?: unknown
  }
  const { revision = 0, labels = [] } = parsed
  if (
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    !Array.isArray(labels) ||
    !labels.every(label => typeof label === 'string') ||
    !Array.isArray(parsed.entries) ||
    !Array.isArray(parsed.deletedBuiltinNames ?? [])
  )
    throw new Error('invalid-category-state')
  const entries = parsed.entries.map(entry => {
    if (
      typeof entry?.name !== 'string' ||
      typeof entry?.category !== 'string' ||
      !entry.name.trim() ||
      !entry.category.trim()
    )
      throw new Error('invalid-category-state')
    return { name: entry.name.trim() as string, category: entry.category.trim() as string }
  })
  const deletedBuiltinNames = ((parsed.deletedBuiltinNames ?? []) as unknown[]).map(name => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('invalid-category-state')
    return name.trim()
  })
  return { entries, deletedBuiltinNames, labels, revision, lastChange: parsed.lastChange }
}

export async function loadAiIconCategoryState() {
  const { entries, deletedBuiltinNames, revision } = await loadCategorySnapshot()
  return { entries, deletedBuiltinNames, revision }
}

/** Bind replacement arrays to the caller's own read, never to another read in this WebView.
 * W06 already owns its Web Lock; native CAS closes the read/write gap without re-entering it. */
export async function saveAiIconCategoryState(
  state: AiIconCategoryState,
  expectedRevision: number,
  beforeWrite?: () => Promise<void>
): Promise<void> {
  if (!Number.isSafeInteger(expectedRevision)) throw new Error('conflict')
  const snapshot = await loadCategorySnapshot()
  if (snapshot.revision !== expectedRevision) throw new Error('conflict')
  await saveCategorySnapshot(
    {
      revision: expectedRevision,
      labels: snapshot.labels,
      entries: state.entries,
      deletedBuiltinNames: state.deletedBuiltinNames,
    },
    beforeWrite
  )
}

/** One optimistic editor per read. A failed write fences all already queued replacements
 * until the editor is reloaded; never rebase a stale full array onto a newer revision. */
export function createCategoryEditor(initialRevision: number) {
  let revision = initialRevision
  let pending = Promise.resolve()
  return (next: AiIconCategoryState) => {
    const copy = structuredClone(next)
    pending = pending.then(async () => {
      await saveAiIconCategoryState(copy, revision)
      revision++
    })
    return pending
  }
}

/** Native SQLite CAS also covers windows outside the Web Locks namespace. */
export async function saveCategorySnapshot(
  state: CategorySnapshot,
  beforeWrite?: () => Promise<void>
): Promise<void> {
  const deduped = new Map<string, AiIconCategoryEntry>()
  for (const entry of state.entries) {
    const name = entry.name.trim()
    const category = entry.category.trim()
    if (!name || !category) continue
    deduped.set(name.toLowerCase(), { name, category })
  }

  if (beforeWrite) await beforeWrite()
  await invoke('set_layout_payload', {
    key: AI_ICON_CATEGORIES_KEY,
    expectedRevision: state.revision,
    payload: JSON.stringify({
      revision: state.revision + 1,
      lastChange: state.lastChange,
      labels: state.labels,
      entries: [...deduped.values()],
      deletedBuiltinNames: state.deletedBuiltinNames,
    }),
  }).catch(error => {
    if (error === '布局已更改，请重新预览。' || error === 'conflict') throw new Error('conflict')
    throw error
  })
}

/** 内置分类参考表（后端静态数据）。 */
export async function loadBuiltinIconCategories(): Promise<AiIconCategoryEntry[]> {
  const result = await invoke<{ entries: AiIconCategoryEntry[] }>('get_builtin_icon_categories')
  return result.entries ?? []
}

/**
 * 合并内置表与用户层：内置表 → 剔除墓碑 → 同名覆盖 → 追加自定义条目。
 * 与后端 load_effective_icon_categories 的语义保持一致。
 */
export function mergeIconCategoryRows(
  builtins: AiIconCategoryEntry[],
  state: AiIconCategoryState
): AiIconCategoryRow[] {
  const deleted = new Set(state.deletedBuiltinNames.map(name => name.toLowerCase()))

  // 同名覆盖保留最后一条（与后端合并语义一致）。
  const overrideByName = new Map<string, AiIconCategoryEntry>()
  state.entries.forEach(entry => {
    overrideByName.set(entry.name.trim().toLowerCase(), entry)
  })
  const lastIndexOf = new Map<string, number>()
  state.entries.forEach((entry, index) => {
    lastIndexOf.set(entry.name.trim().toLowerCase(), index)
  })

  const rows: AiIconCategoryRow[] = builtins.map(builtin => {
    const key = builtin.name.toLowerCase()
    const override = overrideByName.get(key)
    if (!override) {
      return {
        ...builtin,
        origin: 'builtin',
        modified: false,
        deleted: deleted.has(key),
        uid: `b:${key}`,
      }
    }
    return {
      name: builtin.name,
      category: override.category,
      origin: 'builtin',
      modified: override.category !== builtin.category,
      deleted: deleted.has(key),
      uid: `b:${key}`,
    }
  })

  const builtinKeys = new Set(builtins.map(builtin => builtin.name.toLowerCase()))
  state.entries.forEach((entry, index) => {
    const key = entry.name.trim().toLowerCase()
    // 覆盖内置表的条目已并入内置行；同名重复只保留最后一条。
    if (builtinKeys.has(key) || lastIndexOf.get(key) !== index) return
    rows.push({
      name: entry.name,
      category: entry.category,
      origin: 'custom',
      modified: false,
      deleted: false,
      uid: `u:${index}`,
    })
  })

  return rows
}
