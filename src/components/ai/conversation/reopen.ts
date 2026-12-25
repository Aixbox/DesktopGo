import type { ChangePlan } from '../contracts/index'
import { findRecord, desktopJournal } from '../plans/journal'
import type { Choice, Selection } from './scope'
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
