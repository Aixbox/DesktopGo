import { success } from '../contracts/index'
import { desktopJournal, ensure, transaction, unwrap, type Journal } from './journal'

function cliRecord(journal: Journal, planId: string) {
  const row = journal.records.find(record => record.plan.planId === planId)
  ensure(row, 'missing')
  const { context, version } = row.plan
  ensure(version === 1, 'unsupported-version')
  ensure(
    context.source === 'cli' && context.callerId === 'desktopgo:cli' && context.taskId === planId,
    'missing'
  )
  return row
}

// These operations never need a live icon snapshot. Revocation can race a native
// dialog: executeLayout compares the entire journal row again before consuming it.
export async function cliPlan(action: 'result' | 'revoke', planId: string) {
  if (action === 'revoke') {
    return unwrap(
      await transaction(desktopJournal, async (journal, save) => {
        const row = cliRecord(journal, planId)
        ensure(row.plan.state === 'preview' || row.plan.state === 'cancelled', 'conflict')
        if (row.plan.state === 'preview') {
          row.plan.state = 'cancelled'
          row.updatedAt = Date.now()
          await save()
        }
        return success({ planId, revoked: true, state: row.plan.state })
      })
    )
  }
  const { plan, approved, updatedAt } = cliRecord(await desktopJournal.read(), planId)
  const expiresAt = plan.state === 'preview' ? updatedAt + 900_000 : undefined
  return {
    planId,
    revision: plan.revision,
    state: expiresAt && Date.now() >= expiresAt ? 'expired' : plan.state,
    updatedAt,
    expiresAt,
    recoverable: plan.state === 'applied' && Boolean(plan.undoRef),
    approvals: approved?.map(({ at, direction }) => ({ at, direction })) ?? [],
  }
}
