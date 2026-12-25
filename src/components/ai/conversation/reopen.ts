import type { ChangePlan, OperationContext } from '../contracts/index'
import { findRecord, desktopJournal, ensure } from '../plans/journal'
import { callerId, isLayout, type Inventory, type Choice, type Selection } from './scope'
import { equal } from '../plans/layout'
export async function validateRestore(
  restore: ChangePlan,
  now: OperationContext,
  choice: Choice,
  inventory: Inventory
) {
  const { context } = restore
  ensure(
    context.layoutMode === now.layoutMode &&
      context.sessionId === now.sessionId &&
      context.callerId === callerId,
    'conflict'
  )
  for (const id of context.scope.allowedIds) {
    if (!context.scope.protectedIds.includes(id))
      ensure(!now.scope.protectedIds.includes(id), 'protected')
  }
  if (isLayout(choice)) {
    const original = findRecord(await desktopJournal.read(), restore)
    const draft = original.preview ?? original.suspended
    if (draft) ensure(equal(draft.original, inventory.layout), 'conflict')
  }
}
export async function previousChoice(latest: ChangePlan): Promise<[Choice, Partial<Selection>]> {
  const ctx = latest.context
  const row = findRecord(await desktopJournal.read(), latest)
  const mode = row.preview?.mode ?? row.suspended?.mode ?? ctx.layoutMode
  const choice: Choice = ctx.scope.operations.includes('layout.arrange')
    ? ctx.containerId
      ? {
          kind: ctx.containerId.startsWith('folder:')
            ? 'folder'
            : ctx.selectedIds.length
              ? 'selection'
              : 'background',
          source: ctx.source,
          layoutMode: mode,
          containerId: ctx.containerId,
          selectedIds: ctx.selectedIds,
          entryId: crypto.randomUUID(),
        }
      : { kind: 'all', layoutMode: mode }
    : { kind: 'settings' }
  const destination = latest.diffs.find(d => d.kind === 'action' && d.capabilityId === 'group.move')
  return [
    choice,
    {
      locked: ctx.locked,
      destinationId:
        (choice.kind === 'folder' || choice.kind === 'selection') && destination?.kind === 'action'
          ? destination.targetIds[2]
          : undefined,
    },
  ]
}
