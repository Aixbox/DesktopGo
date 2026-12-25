import { arr, lit, obj, oneOf, str, union, type Static } from '@earendil-works/pi-schema'
import {
  mergeIconCategoryRows,
  type CategorySnapshot,
  type AiIconCategoryEntry,
} from '../../../../lib/aiIconCategories'
import { refuse, success } from '../../contracts/index'

export const iconId = str({ minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$' })
const label = str({ minLength: 1, maxLength: 80 })
export const iconIds = arr(iconId, { minItems: 1, maxItems: 200 })
export const categorySchema = union([
  obj({ op: oneOf(['create', 'delete']), category: label }),
  obj({ op: oneOf(['rename', 'merge']), category: label, to: label }),
  obj({ op: oneOf(['assign', 'correct', 'restore']), ids: iconIds, category: label }),
  obj({ op: lit('forget'), ids: iconIds }),
])
export type CategoryCommand = Static<typeof categorySchema>
export const key = (s: string) => s.trim().toLowerCase()
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
export const safeLabel = (s: string) =>
  s.trim() === s && !!s && s.length <= 80 && !/[\\/:\p{Cc}\p{Cf}]/u.test(s)
export function catalog(state: CategorySnapshot, builtins: AiIconCategoryEntry[]) {
  const rows = mergeIconCategoryRows(builtins, state).filter(row => !row.deleted)
  const labels = new Map([...state.labels, ...rows.map(r => r.category)].map(s => [key(s), s]))
  return { rows, labels }
}
function rule(state: CategorySnapshot, name: string) {
  return {
    entry: [...state.entries].reverse().find(e => key(e.name) === key(name)) ?? null,
    deleted: state.deletedBuiltinNames.find(n => key(n) === key(name)) ?? null,
  }
}
export type Patch = {
  revision: number
  rules: {
    name: string
    builtin?: string
    before: ReturnType<typeof rule>
    after: ReturnType<typeof rule>
  }[]
  labels: { before: string | null; after: string | null }[]
}

/** Category operations edit the global name-based knowledge base, never placements. */
export function planRules(
  state: CategorySnapshot,
  builtins: AiIconCategoryEntry[],
  command: CategoryCommand,
  names: string[]
) {
  const { rows, labels } = catalog(state, builtins)
  const patch: Patch = { revision: state.revision, rules: [], labels: [] }
  if ('category' in command && !safeLabel(command.category)) return refuse('invalid')
  const source = 'category' in command ? labels.get(key(command.category)) : undefined
  if ('ids' in command) {
    if (
      !names.length ||
      names.length !== command.ids.length ||
      new Set(command.ids).size !== names.length
    )
      return refuse('invalid')
    for (const name of new Map(names.map(n => [key(n), n])).values()) {
      const before = rule(state, name)
      const builtin = builtins.find(e => key(e.name) === key(name))
      if (command.op === 'restore' ? !before.deleted : !!before.deleted) return refuse('protected')
      if (command.op === 'forget' && !before.entry && !builtin) return refuse('missing')
      const after =
        command.op === 'forget'
          ? { entry: null, deleted: builtin?.name ?? name }
          : { entry: { name, category: source ?? command.category }, deleted: null }
      if (!same(before, after))
        patch.rules.push({ name, builtin: builtin?.category, before, after })
    }
  } else if (command.op === 'create') {
    if (source) return refuse('conflict')
    patch.labels.push({ before: null, after: command.category })
  } else {
    if (!source) return refuse('missing')
    let to: string | null = null
    if ('to' in command) {
      if (!safeLabel(command.to) || key(command.to) === key(source)) return refuse('invalid')
      const existing = labels.get(key(command.to))
      if (command.op === 'merge' ? !existing : !!existing) return refuse('conflict')
      to = existing ?? command.to
    }
    const explicit = state.labels.find(s => key(s) === key(source))
    if (explicit) patch.labels.push({ before: explicit, after: null })
    if (command.op === 'rename' && to) patch.labels.push({ before: null, after: to })
    for (const { name, category } of rows) {
      if (key(category) !== key(source)) continue
      const after = to
        ? { entry: { name, category: to }, deleted: null }
        : { entry: null, deleted: name }
      patch.rules.push({
        name,
        builtin: builtins.find(e => key(e.name) === key(name))?.category,
        before: rule(state, name),
        after,
      })
    }
  }
  return success(patch.rules.length || patch.labels.length ? patch : null)
}

/** Undo is a compare-and-swap of touched rules only. Unrelated later edits survive. */
export function transition(state: CategorySnapshot, patch: Patch, undo: boolean) {
  if (!undo && state.revision !== patch.revision) return refuse('conflict')
  const from = undo ? 'after' : 'before',
    to = undo ? 'before' : 'after'
  const next = structuredClone(state)
  for (const change of patch.labels) {
    const label = change.before ?? change.after!
    const index = next.labels.findIndex(s => key(s) === key(label))
    if ((next.labels[index] ?? null) !== change[from]) return refuse('conflict')
    if (index !== -1) next.labels.splice(index, 1)
    if (change[to]) next.labels.push(change[to])
  }
  const affected = new Set(patch.rules.map(r => key(r.name)))
  next.entries = next.entries.filter(e => !affected.has(key(e.name)))
  next.deletedBuiltinNames = next.deletedBuiltinNames.filter(n => !affected.has(key(n)))
  for (const change of patch.rules) {
    if (!same(rule(state, change.name), change[from])) return refuse('conflict')
    const { entry, deleted } = change[to]
    if (entry) next.entries.push(entry)
    if (deleted) next.deletedBuiltinNames.push(deleted)
  }
  return success(next)
}
