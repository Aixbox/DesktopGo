import { compile, int, obj, oneOf, str } from '@earendil-works/pi-schema'
import { refuse, success, type Result } from '../contracts/index'
import { publicValue } from '../runtime/privacy'

export interface SkillDraft {
  name: string
  description: string
  keepDock: boolean
  unknownLimit: number
  groupBy: 'none' | 'work' | '工作' | 'purpose' | 'category'
}
export interface Skill extends SkillDraft {
  id: string
  revision: string
}
export type SkillRef = Pick<Skill, 'id' | 'revision'>
export const skillRef = {
  id: str({ pattern: '^skill:[a-f0-9-]{36}$' }),
  revision: str({ pattern: '^[a-f0-9-]{36}$' }),
}
const ref = compile(obj(skillRef))
const fields = compile(
  obj({
    name: str({ minLength: 1, maxLength: 48 }),
    description: str({ maxLength: 180 }),
    unknownLimit: int({ minimum: 0, maximum: 20 }),
    groupBy: oneOf(['none', 'work', '工作', 'purpose', 'category']),
  })
)
function valid(draft: SkillDraft) {
  if (!draft || typeof draft.keepDock !== 'boolean') return false
  const { keepDock, ...rest } = draft
  return (
    fields.check(rest) &&
    !!draft.name.trim() &&
    publicValue(rest, []) &&
    !/[\p{Cc}\p{Cf}]/u.test(draft.name + draft.description) &&
    (keepDock || draft.unknownLimit > 0 || draft.groupBy !== 'none')
  )
}

// A closed recipe, not an instruction language. Local labels never enter Pi tool results.
export function skillSteps(skill: SkillDraft) {
  return [
    ...(skill.keepDock ? [{ kind: 'keepDock' as const }] : []),
    ...(skill.unknownLimit ? [{ kind: 'unknownOnly' as const, limit: skill.unknownLimit }] : []),
    ...(skill.groupBy !== 'none' ? [{ kind: 'sidebar' as const, by: skill.groupBy }] : []),
  ]
}

const key = 'desktopgo:ai:skills:v1'
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>
type Lock = <T>(action: () => T) => Promise<T>

/** One atomic replacement under a same-origin cross-window lock. Never overwrite unreadable data. */
export function createSkillStore(
  storage: StoragePort = localStorage,
  lock: Lock = action => navigator.locks.request(key, action),
  writable:()=>boolean=()=>true
) {
  function list(): Result<Skill[]> {
    try {
      const raw = storage.getItem(key)
      if (raw === null) return success([])
      if (raw.length > 128000) return refuse('invalid')
      const rows = JSON.parse(raw)
      if (!Array.isArray(rows) || rows.length > 100) return refuse('invalid')
      const seen = new Set<string>()
      for (const { id, revision, ...draft } of rows) {
        if (!ref.check({ id, revision }) || seen.has(id) || !valid(draft as SkillDraft))
          return refuse('invalid')
        seen.add(id)
      }
      return success(rows)
    } catch {
      return refuse('failed')
    }
  }
  function load(expected: SkillRef): Result<Skill> {
    const rows = list()
    if (!rows.ok) return refuse(rows.reason)
    const item = rows.value.find(s => s.id === expected.id)
    if (!item) return refuse('missing')
    return item.revision === expected.revision ? success(item) : refuse('conflict')
  }
  async function change(draft: SkillDraft | null, expected?: SkillRef): Promise<Result<Skill>> {
    try {
      const input = structuredClone(draft)
      const previous = structuredClone(expected)
      if (
        (input === null ? !previous : !valid(input)) ||
        (previous !== undefined && !ref.check(previous))
      )
        return refuse('invalid')
      return await lock((): Result<Skill> => {
        const rows = list()
        if (!rows.ok) return refuse(rows.reason)
        const index = rows.value.findIndex(s => s.id === previous?.id)
        if (previous && rows.value[index]?.revision !== previous.revision) return refuse('conflict')
        if (!previous && rows.value.length >= 100) return refuse('budget')
        const item = input
          ? {
              ...input,
              name: input.name.trim(),
              description: input.description.trim(),
              id: previous?.id ?? `skill:${crypto.randomUUID()}`,
              revision: crypto.randomUUID(),
            }
          : rows.value[index]
        if (!input) rows.value.splice(index, 1)
        else if (previous) rows.value[index] = item
        else rows.value.unshift(item)
        if(!writable())return refuse('denied')
        storage.setItem(key, JSON.stringify(rows.value))
        return success(item)
      })
    } catch {
      return refuse('failed')
    }
  }
  return {
    list,
    load,
    save: (draft: SkillDraft, previous?: SkillRef) =>
      draft ? change(draft, previous) : Promise.resolve(refuse('invalid')),
    remove: (previous: SkillRef) => change(null, previous),
  }
}
export type SkillStore = ReturnType<typeof createSkillStore>
