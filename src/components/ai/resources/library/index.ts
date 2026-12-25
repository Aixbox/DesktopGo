import { int, obj, opt, str, type Schema } from '@earendil-works/pi-schema'
import {
  refuse,
  success,
  type CapabilityRegistry,
  type OperationContext,
  type Result,
} from '../../contracts/index'
import type { ActionDiff, PlanCoordinator } from '../../plans'
import { ensure, PlanError } from '../../plans/journal'
import { adaptVersion, compareLayouts, readVersion } from '../../../layout-library/versions'
import { readLayoutStrict } from '../../../icon-grid/services/layoutStore'
import { listLayoutVersions } from '../../../layout-library/layoutLibrary'
import {
  actions,
  checkLockedSelection,
  diffId,
  layoutTargets,
  metadata,
  safeLabel,
  snapshot,
  type Action,
  type SnapshotReader,
} from './model'
export * from './context'
export * from './model'
export * from './executor'

const versionId = str({ minLength: 1, maxLength: 100 })
const name = str({ minLength: 1, maxLength: 40 })
const schemas: Record<Action, Schema> = {
  'library.list': obj({
    offset: opt(int({ minimum: 0 })),
    limit: opt(int({ minimum: 1, maximum: 30 })),
  }),
  'library.compare': obj({ versionId, otherId: opt(versionId) }),
  'library.preview': obj({ versionId }),
  'library.apply': obj({ versionId }),
  'library.save': obj({ name }),
  'library.copy': obj({ versionId, name }),
  'library.rename': obj({ versionId, name }),
  'library.delete': obj({ versionId }),
}
interface Args {
  versionId?: string
  otherId?: string
  name?: string
  offset?: number
  limit?: number
}
function resolveArgs(read: SnapshotReader, context: OperationContext, id: Action, args: Args) {
  const state = snapshot(read, context)
  const container = `library:${state.mode}`
  const { offset = 0, limit = 15 } = args
  const page = state.versions.slice(offset, offset + limit)
  const lookup = (key?: string) => state.versions.find(v => v.id === key)
  const version = lookup(args.versionId),
    other = lookup(args.otherId)
  const layout = version && state.layouts.get(version.id)
  const comparing = other ? state.layouts.get(other.id) : state.current
  const targets = new Set([container])
  if (id === 'library.list') page.forEach(v => targets.add(v.id))
  else {
    checkLockedSelection(context, args.versionId)
    if (args.otherId) checkLockedSelection(context, args.otherId)
    if (args.name !== undefined) ensure(safeLabel(args.name), 'invalid')
    if (id === 'library.save') ensure(state.current, 'missing')
    else {
      ensure(version && version.scope === state.mode, 'missing')
      targets.add(version.id)
      if (id === 'library.rename' || id === 'library.delete') {
        ensure(version.kind === 'saved' && safeLabel(version.name), 'protected')
        ensure(args.name !== version.name, 'invalid')
      } else {
        ensure(layout, 'unavailable')
        layoutTargets(layout).forEach(t => targets.add(t))
      }
    }
    if (id === 'library.compare' && args.otherId) {
      ensure(other && comparing, 'missing')
      targets.add(other.id)
      layoutTargets(comparing).forEach(t => targets.add(t))
    }
    if (
      ['library.save', 'library.preview', 'library.apply'].includes(id) ||
      (id === 'library.compare' && !other)
    )
      layoutTargets(state.current).forEach(t => targets.add(t))
    if (id === 'library.apply' || id === 'library.preview') {
      for (const icon of state.icons) {
        ensure(!icon.hiddenEntry, 'protected')
        targets.add(icon.id)
      }
    }
  }
  return { state, version, layout, other, comparing, page, offset, limit, targetIds: [...targets] }
}

/** L0/L1 only: callers get a redacted summary or a W02 immutable plan reference. */
export function registerLibraryCapabilities(
  registry: CapabilityRegistry,
  read: SnapshotReader,
  plans: Pick<PlanCoordinator, 'create'>
) {
  const removers = actions.map(id => {
    const resolved = new WeakMap<object, ReturnType<typeof resolveArgs>>()
    return registry.register({
      ...metadata(id),
      parameters: schemas[id],
      resolve(input, context) {
        try {
          const args = input as Args
          const value = resolveArgs(read, context, id, args)
          resolved.set(args, value)
          return success(value.targetIds)
        } catch (error) {
          return refuse(error instanceof PlanError ? error.reason : 'invalid')
        }
      },
      async execute(input, request): Promise<Result<unknown>> {
        const args = input as Args
        const result = resolved.get(args)
        if (!result) return refuse('denied')
        const { state, version, layout, other, comparing, page, limit, offset, targetIds } = result
        const { context } = request
        const mode = state.mode
        try {
          if (id === 'library.list') {
            const live = await listLayoutVersions(mode)
            if (request.signal.aborted) return refuse('cancelled')
            if (
              snapshot(read, context) !== state ||
              page.some(v => !live.some(row => row.id === v.id && row.revision === v.revision))
            )
              return refuse('conflict')
            return success({
              mode,
              versions: page.map(v => ({
                id: v.id,
                revision: v.revision,
                kind: v.kind,
                name: safeLabel(v.name) ? v.name : null,
                createdAt: v.createdAt,
              })),
              nextOffset: offset + limit < state.versions.length ? offset + limit : null,
            })
          }
          if (version) await readVersion(mode, version)
          if (other) await readVersion(mode, other)
          if (
            JSON.stringify(await readLayoutStrict(mode)) !== JSON.stringify(state.current) ||
            snapshot(read, context) !== state
          )
            return refuse('conflict')
          if (request.signal.aborted) return refuse('cancelled')
          if (id === 'library.compare' && layout)
            return success(compareLayouts(comparing ?? null, layout))
          const adaptation =
            layout && (id === 'library.preview' || id === 'library.apply')
              ? adaptVersion(
                  layout,
                  state.icons.map(i => i.id)
                )
              : null
          const impact = adaptation
            ? {
                ...compareLayouts(state.current, adaptation.draft),
                missing: adaptation.missing.length,
                retained: adaptation.retained.length,
              }
            : undefined
          if (id === 'library.preview') return success({ mode, impact, next: 'library.apply' })
          const diff: ActionDiff = {
            kind: 'action',
            id: diffId(version?.revision ?? state.current?.revision ?? 0),
            capabilityId: id,
            capabilityVersion: 1,
            targetIds,
            dependsOn: [],
            risk: id === 'library.delete' ? 'L4' : 'L2',
            preview: id === 'library.apply' ? 'live' : 'description',
            recovery: id === 'library.delete' ? 'none' : 'undo',
            before: version && safeLabel(version.name) ? version.name! : mode,
            after:
              args.name ??
              (id === 'library.delete' ? '永久删除 / Permanently delete' : JSON.stringify(impact)),
          }
          const plan = await plans.create(context, {
            changes: [diff],
            layoutIds: id === 'library.apply' ? [diff.id] : [],
          })
          if (!plan.ok) return refuse(plan.reason)
          if (!plan.value) return success({ unchanged: true })
          return success({
            planId: plan.value.planId,
            revision: plan.value.revision,
            impact,
            risk: diff.risk,
            next: 'confirmation-required',
          })
        } catch (error) {
          return refuse(error instanceof PlanError ? error.reason : 'conflict')
        }
      },
    })
  })
  return () => removers.forEach(remove => remove())
}
