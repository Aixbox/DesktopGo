import { listen, emitTo } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type {
  ChangePlan,
  PlanRef,
  Authority,
  OperationContext,
  ConfirmationScope,
} from '../../contracts/index'
import { refuse, success } from '../../contracts/index'
import { desktopJournal, findRecord, ensure, transaction, unwrap } from '../../plans/journal'
import { equal } from '../../plans/layout'
import { backupTarget, createBackupFlow, backupOperations, type BackupAction } from './flow'

export const wantsBackup = (text: string) =>
  /先.{0,6}备份|备份.{0,10}(?:后|再|然后|才)|(?:之前|前).{0,4}备份|back\s*up.{0,25}(?:first|before|then)|after.{0,12}back\s*up/i.test(
    text
  )
export async function pinBackup(plan: ChangePlan) {
  unwrap(
    await transaction(desktopJournal, async (journal, save) => {
      const row = findRecord(journal, plan)
      ensure(equal(plan, row.plan) && plan.state === 'preview', 'conflict')
      if (!row.backupRequired) {
        row.backupRequired = true
        await save()
      }
      return success(null)
    })
  )
}
const event = 'desktopgo-zip-request',
  reply = 'desktopgo-zip-reply',
  stop = 'desktopgo-zip-stop'
type Gate = PlanRef & { taskId: string; nonce: string }
// Address a private, single-use challenge to settings. No ZIP handle, path,
// confirmation scope or layout ever travels through the event bus.
export async function requestBackup(plan: ChangePlan, signal: AbortSignal) {
  if (signal.aborted || getCurrentWindow().label !== 'ai') return false
  const gate: Gate = {
    planId: plan.planId,
    revision: plan.revision,
    taskId: plan.context.taskId,
    nonce: crypto.randomUUID(),
  }
  let finish!: (ok: boolean) => void
  const result = new Promise<boolean>(resolve => {
    finish = resolve
  })
  const abort = () => finish(false)
  const off = await listen<{ gate: Gate; ok: boolean }>(reply, ({ payload }) => {
    if (equal(gate, payload?.gate)) finish(payload.ok === true)
  })
  signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, 300000)
  let interval: ReturnType<typeof setInterval> | undefined
  try {
    if (signal.aborted) return false
    await invoke('create_settings_window', { tab: 'backup-create', returnToMain: false })
    await invoke('activate_settings_window')
    const send = () => void emitTo('settings', event, gate).catch(abort)
    if (signal.aborted) return false
    interval = setInterval(send, 750)
    send()
    return (await result) && !signal.aborted
  } finally {
    clearTimeout(timer)
    clearInterval(interval)
    off()
    signal.removeEventListener('abort', abort)
    void emitTo('settings', stop, gate).catch(() => {})
  }
}

// Settings reconstructs identity from the journal. A navigation, a previous
// successful save, or the assistant's confirmation cannot authorize this action.
export async function personalBackup(
  action: BackupAction,
  context: OperationContext,
  ref: PlanRef,
  signal: AbortSignal
) {
  const id = backupOperations[action],
    callId = crypto.randomUUID(),
    expiresAt = Date.now() + 300000
  const scope = { allowedIds: [backupTarget], protectedIds: [], operations: [id] }
  const local = { ...context, scope, source: 'settings' as const }
  const confirmation: ConfirmationScope = {
    planId: ref.planId,
    revision: ref.revision,
    targetIds: [backupTarget],
    risk: 'L3',
    diffIds: [callId],
  }
  let used = false
  const authority: Authority = {
    now: Date.now,
    current: check =>
      !signal.aborted &&
      check.callId === callId &&
      equal(local, check.context) &&
      check.capability.id === id &&
      equal(check.targetIds, [backupTarget])
        ? success({
            callerId: local.callerId,
            version: local.authorizationVersion,
            scope,
            expiresAt,
          })
        : refuse('denied'),
    consume(check) {
      if (used || !authority.current(check).ok || !equal(check.confirmation, confirmation))
        return refuse('denied')
      used = true
      return success(null)
    },
  }
  const flow = createBackupFlow(authority)
  unwrap(await flow.verify(action, { context: local, signal, confirmation, callId }))
  return flow.status()
}
export function mountBackupGate(english: boolean) {
  if (getCurrentWindow().label !== 'settings') return
  const seen = new Set<string>()
  let active = true,
    pending: { gate: Gate; abort: AbortController } | undefined
  const listeners = [
    listen<Gate>(stop, ({ payload }) => {
      if (pending && equal(payload, pending.gate)) pending.abort.abort()
    }),
    listen<Gate>(event, async ({ payload: gate }) => {
      if (!active || pending || !gate?.nonce || seen.has(gate.nonce)) return
      seen.add(gate.nonce)
      const abort = new AbortController()
      pending = { gate, abort }
      let ok = false
      try {
        const read = async () => findRecord(await desktopJournal.read(), gate)
        const row = await read(),
          p = row.plan
        ensure(
          row.backupRequired &&
            p.state === 'preview' &&
            p.context.taskId === gate.taskId &&
            p.context.mode === 'collaborate',
          'denied'
        )
        const message = english
          ? 'Create and verify a full ZIP before applying this revision? Includes credentials, private data, history, settings and the icon library. Cancelling blocks all changes.'
          : '应用此版本前创建并校验完整 ZIP？包含凭据、私人数据、设置、记录和图标库。取消将阻止本次更改。'
        if (
          abort.signal.aborted ||
          (await window.confirm(`${message}\n${p.planId} · v${p.revision} · L3`)) !== true
        )
          return
        ensure(equal(p, (await read()).plan) && !abort.signal.aborted, 'conflict')
        await personalBackup('create', p.context, p, abort.signal)
        ok = !abort.signal.aborted && equal(p, (await read()).plan)
      } catch {
        ok = false
      } finally {
        pending = undefined
        if (active) void emitTo('ai', reply, { gate, ok }).catch(() => {})
      }
    }),
  ]
  return () => {
    active = false
    pending?.abort.abort()
    listeners.forEach(l => void l.then(off => off()).catch(() => {}))
  }
}
