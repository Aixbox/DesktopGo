import { invoke } from '@tauri-apps/api/core'
import type {
  ChangePlan,
  LayoutDraft,
  PersistedLayout,
  PlanRef,
  Result,
  Refusal,
} from '../contracts'
import { refuse } from '../contracts/index'

export interface PlanRecord {
  plan: ChangePlan
  backupRequired?: true
  cliPolicyRevision?: number
  preview?: LayoutDraft
  /** Preserve drag history while a layout dependency is unchecked. Never executable. */
  suspended?: LayoutDraft
  layoutIds: string[]
  settingsVersion?: { baseline: string; revision: number }
  atomicGroups?: readonly (readonly string[])[]
  separateConfirmations?: readonly string[]
  updatedAt: number
  approved?: { at: number; ids: string[]; direction: 'submit' | 'undo'; callId?: string }[]
  receipts: { ids: string[]; ref?: string; layout?: PersistedLayout }[]
}
export interface Journal {
  version: 1
  revision: number
  records: PlanRecord[]
}
export interface JournalStorage {
  read(): Promise<Journal>
  /** Must fail atomically if the persisted revision has changed. */
  write(next: Journal, expectedRevision: number): Promise<void>
}
const journalName = 'desktopgo.ai.plans.v1'
export const desktopJournal: JournalStorage = {
  async read() {
    const raw = await invoke<string | null>('get_layout_payload', { key: journalName })
    if (raw === null) return { version: 1, revision: 0, records: [] }
    const data: Journal = JSON.parse(raw)
    if (data.version !== 1 || !Array.isArray(data.records) || !Number.isSafeInteger(data.revision))
      throw new Error('Unsupported journal')
    return data
  },
  write: (next, expectedRevision) =>
    invoke('set_layout_payload', {
      key: journalName,
      payload: JSON.stringify(next),
      expectedRevision,
    }),
}

export class PlanError extends Error {
  readonly reason: Refusal
  constructor(reason: Refusal) {
    super(reason)
    this.reason = reason
  }
}
export function ensure(condition: unknown, reason: Refusal = 'invalid'): asserts condition {
  if (!condition) throw new PlanError(reason)
}
export function unwrap<T>(result: Result<T>) {
  if (!result.ok) throw new PlanError(result.reason)
  return result.value
}
export function findRecord(journal: Journal, ref: PlanRef) {
  const row = journal.records.find(r => r.plan.planId === ref.planId)
  ensure(row, 'missing')
  ensure(row.plan.version === 1, 'unsupported-version')
  ensure(row.plan.revision === ref.revision, 'conflict')
  return row
}
export async function guarded<T>(run: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return structuredClone(await run())
  } catch (e) {
    return refuse(e instanceof PlanError ? e.reason : 'unavailable')
  }
}

// One writer across webviews. Native SQLite CAS is also required: locks alone don't
// protect against a second WebView profile or a delayed IPC from a closed window.
let activeTransactions = 0
export async function transaction<T>(
  storage: JournalStorage,
  run: (journal: Journal, save: () => Promise<void>) => Promise<Result<T>>,
  onlyIfIdle = false
) {
  return guarded<T>(async () => {
    const work = async () => {
      const journal = structuredClone(await storage.read())
      const save = async () => {
        const expected = journal.revision
        // Reject raw execution envelopes even if they arrived via an untyped IPC
        // object. The journal only stores public state and host-local opaque IDs.
        ensure(
          !/"(?:api[_-]?key|password|secret|token|authorization|args|path|target_path|icon_base64|credentials|headers)"\s*:/i.test(
            JSON.stringify(journal.records)
          ),
          'protected'
        )
        try {
          await storage.write(structuredClone({ ...journal, revision: expected + 1 }), expected)
          journal.revision = expected + 1
        } catch {
          throw new PlanError('conflict')
        }
      }
      return run(journal, save)
    }
    if (onlyIfIdle) ensure(activeTransactions === 0, 'conflict')
    activeTransactions++
    try {
      if (!globalThis.navigator?.locks) return await work()
      return await navigator.locks.request(journalName, { ifAvailable: onlyIfIdle }, lock => {
        ensure(lock, 'conflict')
        return work()
      })
    } finally {
      activeTransactions--
    }
  })
}

export function retain(journal: Journal, row: PlanRecord, limit: number) {
  const records = [row, ...journal.records.filter(other => other !== row)]
  const latest = records.find(r => r.plan.undoRef)
  journal.records = records.filter(
    (record, i) => i < limit || record === latest || record.plan.state === 'applying'
  )
}
