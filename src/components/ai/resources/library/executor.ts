import { refuse, success, type ExecutionRequest, type Result } from '../../contracts/index'
import type {
  ActionDiff,
  ActionEffect,
  ActionExecutor,
  JournalStorage,
  PlanHost,
} from '../../plans'
import { desktopJournal, ensure, guarded } from '../../plans/journal'
import {
  deleteLayoutVersion,
  getLayoutVersion,
  renameLayoutVersion,
} from '../../../layout-library/layoutLibrary'
import {
  readLayoutPayload,
  parsePersistedLayoutStrict,
} from '../../../icon-grid/services/layoutStore'
import { saveNamed } from '../../../layout-library/versions'
import {
  actions,
  checkLockedSelection,
  layoutTargets,
  metadata,
  revisionOf,
  safeLabel,
  snapshot,
  type SnapshotReader,
  type Write,
} from './model'

const validWrites = actions.filter(
  id => !['library.list', 'library.compare', 'library.preview'].includes(id)
)
function validate(diff: ActionDiff, request: ExecutionRequest) {
  const scope = request.context.layoutMode
  const id = diff.capabilityId as Write
  checkLockedSelection(request.context, id === 'library.save' ? undefined : diff.targetIds[1])
  ensure(
    validWrites.includes(id) &&
      diff.targetIds[0] === `library:${scope}` &&
      diff.capabilityVersion === 1
  )
  ensure(id === 'library.delete' || id === 'library.apply' || safeLabel(diff.after), 'protected')
  ensure(id !== 'library.rename' || safeLabel(diff.before), 'protected')
  const info = metadata(id, true)
  ensure(diff.risk === info.risk && diff.recovery === (id === 'library.delete' ? 'none' : 'undo'))
  return { scope, id, revision: revisionOf(diff), info }
}
async function source(diff: ActionDiff, request: ExecutionRequest, read: SnapshotReader) {
  const state = snapshot(read, request.context)
  const { scope, id, revision } = validate(diff, request)
  if (id === 'library.save') {
    const payload = await readLayoutPayload(scope)
    ensure(payload, 'missing')
    const parsed = parsePersistedLayoutStrict(payload, scope)
    ensure(
      (parsed.revision ?? 0) === revision &&
        JSON.stringify(parsed) === JSON.stringify(state.current),
      'conflict'
    )
    ensure(
      layoutTargets(parsed).every(t => diff.targetIds.includes(t)),
      'protected'
    )
    return { payload, version: undefined }
  }
  const version = await getLayoutVersion(diff.targetIds[1])
  ensure(version && version.scope === scope && version.revision === revision, 'conflict')
  if (id === 'library.rename' || id === 'library.delete') {
    ensure(version.kind === 'saved', 'protected')
    ensure((version.name ?? '') === diff.before, 'conflict')
  } else {
    const parsed = parsePersistedLayoutStrict(version.payload, scope)
    ensure(JSON.stringify(parsed) === JSON.stringify(state.layouts.get(version.id)), 'conflict')
    ensure(
      layoutTargets(parsed).every(t => diff.targetIds.includes(t)),
      'protected'
    )
  }
  return { version, payload: version.payload }
}

/** Combine these trusted ports with W02. The registry never receives either writer. */
export function libraryPorts(
  read: SnapshotReader,
  storage: JournalStorage = desktopJournal
): Pick<PlanHost, 'resolve'> & { actions: ActionExecutor } {
  const resolve: PlanHost['resolve'] = (row, diff, direction, request) =>
    guarded(async () => {
      ensure(diff.kind === 'action')
      const { id, info, scope } = validate(diff, request)
      ensure(row.plan.diffs.length === 1 && row.plan.context.layoutMode === scope, 'conflict')
      if (direction === 'submit') {
        const state = snapshot(read, request.context)
        await source(diff, request, read)
        if (id === 'library.apply') {
          ensure(row.preview?.mode === scope && row.layoutIds.includes(diff.id))
          const targets = [
            ...layoutTargets(row.preview.original),
            ...layoutTargets(row.preview.draft),
          ]
          ensure(
            targets.every(t => diff.targetIds.includes(t)),
            'protected'
          )
          const current = state.icons.map(i => i.id).sort()
          ensure(
            JSON.stringify(current) ===
              JSON.stringify(
                row.preview.draft.items
                  .flatMap(i =>
                    i.type === 'icon' ? [i.key] : i.type === 'folder' ? i.children : []
                  )
                  .sort()
              ),
            'conflict'
          )
        }
      }
      return success({ capability: info, targetIds: diff.targetIds })
    })
  const apply = async (
    diff: ActionDiff,
    request: ExecutionRequest,
    beforeWrite?: () => Promise<void>
  ): Promise<Result<ActionEffect>> => {
    let attempted = false
    try {
      const { id, scope } = validate(diff, request)
      ensure(id !== 'library.apply')
      const { version, payload } = await source(diff, request, read)
      if (request.signal.aborted) return refuse('cancelled')
      snapshot(read, request.context)
      const check = async () => {
        if (beforeWrite) await beforeWrite()
        ensure(!request.signal.aborted && snapshot(read, request.context), 'cancelled')
        attempted = true
      }
      if (id === 'library.delete' || id === 'library.rename') await check()
      if (id === 'library.delete' && version) {
        await deleteLayoutVersion(version.id, version)
        ensure((await getLayoutVersion(version.id)) === null)
        return success({ diffId: diff.id, state: 'applied' })
      }
      const saved =
        id === 'library.rename' && version
          ? await renameLayoutVersion(version.id, diff.after, version).then(() => ({
              ...version,
              revision: version.revision + 1,
            }))
          : await saveNamed(scope, diff.after, version, payload, check)
      const actual = await getLayoutVersion(saved.id)
      ensure(
        actual &&
          actual.kind === 'saved' &&
          actual.name === diff.after &&
          actual.scope === scope &&
          actual.revision === saved.revision &&
          actual.payload === payload
      )
      return success({
        diffId: diff.id,
        state: 'applied',
        compensationRef: JSON.stringify(['library', diff.id, saved.id, saved.revision]),
      })
    } catch {
      return attempted
        ? success({ diffId: diff.id, state: 'manual', reason: 'partial' })
        : refuse('conflict')
    }
  }
  const compensate: ActionExecutor['compensate'] = (ref, request, beforeWrite) =>
    guarded(async () => {
      const [prefix, diffId, versionId, revision] = JSON.parse(ref)
      ensure(prefix === 'library')
      const row = (await storage.read()).records.find(r => r.plan.diffs.some(d => d.id === diffId))
      const diff = row?.plan.diffs.find(d => d.id === diffId)
      ensure(
        row && diff?.kind === 'action' && row.plan.context.callerId === request.context.callerId,
        'missing'
      )
      const { scope, id } = validate(diff, request)
      ensure(id === 'library.save' || id === 'library.copy' || id === 'library.rename')
      const current = await getLayoutVersion(versionId)
      ensure(
        current &&
          current.scope === scope &&
          current.kind === 'saved' &&
          current.revision === revision &&
          current.name === diff.after,
        'conflict'
      )
      if (beforeWrite) await beforeWrite()
      if (request.signal.aborted) return refuse('cancelled')
      if (id === 'library.rename') {
        ensure(current.id === diff.targetIds[1])
        await renameLayoutVersion(current.id, diff.before, current)
        const restored = await getLayoutVersion(current.id)
        ensure(restored?.name === diff.before && restored.revision === revision + 1, 'partial')
      } else {
        await deleteLayoutVersion(current.id, current)
        ensure((await getLayoutVersion(current.id)) === null, 'partial')
      }
      return success({ diffId, state: 'restored' as const })
    })
  return { resolve, actions: { apply, compensate } }
}
