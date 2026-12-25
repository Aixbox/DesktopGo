import {
  checkScope,
  refuse,
  success,
  type Authority,
  type AuthorizationCheck,
  type CapabilityRegistry,
  type ExecutionRequest,
  type OperationContext,
  type PlanRef,
  type Result,
} from '../../contracts/index'
import type { ActionDiff, ActionEffect, ActionExecutor, PlanHost } from '../../plans'
import {
  entryInfo,
  entryKinds,
  entrySchemas,
  libraryTarget,
  type EntryArgs,
  type EntryKind,
} from './catalog'
import {
  clean,
  localPath,
  owner,
  prepare,
  targets,
  validVersion,
  versionOf,
  type ImportBatch,
  type LocalInput,
  type Pending,
} from './prepare'
import { desktopEntries, type EntryServices } from './service'

export interface EntryReview extends PlanRef {
  kind: EntryKind
  caller: string
  target: string
  before: string
  after: string
  undo: boolean
}
export interface EntryHost {
  authority: Authority
  stage(diff: ActionDiff, request: ExecutionRequest): Promise<Result<PlanRef>>
  // Trusted UI only, never a model or CLI callback.
  confirm(review: EntryReview, signal: AbortSignal): Promise<boolean>
  changed(placeNewIcons?: boolean): void
}
const keyFor = (d: ActionDiff) => `entry-undo:${d.id}`
const same = (a: ActionDiff, b: ActionDiff) =>
  a.id === b.id &&
  a.capabilityId === b.capabilityId &&
  a.capabilityVersion === b.capabilityVersion &&
  a.risk === b.risk &&
  a.before === b.before &&
  a.after === b.after &&
  a.recovery === b.recovery &&
  a.preview === b.preview &&
  !b.dependsOn.length &&
  JSON.stringify(a.targetIds) === JSON.stringify(b.targetIds)
const manual = (d: ActionDiff): Result<ActionEffect> => ({
  ok: false,
  reason: 'partial',
  partial: { diffId: d.id, state: 'manual', reason: 'partial' },
})
const conflict = (e: unknown) =>
  e === 'entry-conflict' || (e instanceof Error && e.message === 'entry-conflict')
export function createEntryManager(host: EntryHost, service: EntryServices = desktopEntries) {
  const inputs = new Map<string, LocalInput>()
  const pending = new Map<string, Pending>()
  const active = new Set<string>()
  const now = () => host.authority.now()
  function issue(
    kind: LocalInput['kind'],
    targetId: string,
    raw: string,
    c: OperationContext,
    batch?: ImportBatch
  ) {
    for (const [id, i] of inputs) if (i.until <= now()) inputs.delete(id)
    const handle = `selection-${crypto.randomUUID()}`
    inputs.set(handle, {
      kind,
      targetId,
      raw,
      batch,
      owner: owner(c, kind === 'import'),
      until: now() + 600000,
    })
    return { handle, targetId }
  }
  async function pick(context: OperationContext, targetId = libraryTarget, artwork = false) {
    const c = structuredClone(context)
    const importing = targetId === libraryTarget
    if (
      c.mode === 'suggest' ||
      !checkScope(c.scope, entryInfo(importing ? 'import' : artwork ? 'artwork' : 'directory').id, [
        targetId,
      ]).ok
    )
      throw new Error('denied')
    const paths = [...new Set(await service.pick(!importing && !artwork, artwork))]
    if (artwork && (importing || paths.some(p => !/\.(png|jpe?g|webp|ico)$/i.test(p))))
      throw new Error('invalid')
    if (paths.length > 100 || (!importing && paths.length > 1) || paths.some(p => !localPath(p)))
      throw new Error('invalid')
    let batch: ImportBatch | undefined
    if (importing && paths.length) {
      const version = versionOf(await service.read(libraryTarget), libraryTarget)
      if (!version) throw new Error('entry-conflict')
      batch = { version, baseline: c.baseline, advance: false }
    }
    return paths.map(raw => ({
      ...issue(importing ? 'import' : artwork ? 'artwork' : 'directory', targetId, raw, c, batch),
      label: raw.split('\\').pop() || raw,
    }))
  }
  function launchInput(c: OperationContext, targetId: string, raw: string) {
    if (raw.length > 4096 || !clean(raw)) throw new Error('invalid')
    return issue('arguments', targetId, raw.trim(), c)
  }
  function register(registry: CapabilityRegistry) {
    const unregister = entryKinds.map(kind =>
      registry.register({
        ...entryInfo(kind, true),
        parameters: entrySchemas[kind],
        resolve(args: EntryArgs) {
          return success(targets(kind, args))
        },
        async execute(args: EntryArgs, request: ExecutionRequest) {
          const allowed = checkScope(request.context.scope, entryInfo(kind).id, targets(kind, args))
          if (!allowed.ok) return allowed
          const local = inputs.get(args.handle ?? '')
          const result = await prepare(service, kind, args, request.context, local, now()).catch(
            e => refuse(conflict(e) ? 'conflict' : 'unavailable')
          )
          if (!result.ok) return result
          if (request.signal.aborted || (args.handle && inputs.get(args.handle) !== local))
            return refuse('cancelled')
          if (args.handle) inputs.delete(args.handle)
          for (const [id, p] of pending) if (p.expires <= now()) pending.delete(id)
          const p = result.value
          if (p.batch) {
            // A fresh context can be accepted only once per own committed import,
            // with the exact library fingerprint returned inside its native lock.
            if (
              p.batch.version !== p.version ||
              (!p.batch.advance && p.batch.baseline !== request.context.baseline)
            )
              return refuse('conflict')
            p.batch.baseline = request.context.baseline
            p.batch.advance = false
          }
          pending.set(p.diff.id, p)
          try {
            const ref = await host.stage(structuredClone(p.diff), request)
            if (!ref.ok || request.signal.aborted) {
              pending.delete(p.diff.id)
              return ref.ok ? refuse('cancelled') : refuse(ref.reason)
            }
            return success({
              planId: ref.value.planId,
              revision: ref.value.revision,
              diffId: p.diff.id,
              risk: p.diff.risk,
              next: 'preview',
            })
          } catch {
            pending.delete(p.diff.id)
            return refuse('failed')
          }
        },
      })
    )
    return () => {
      unregister.forEach(fn => fn())
      pending.clear()
      inputs.clear()
    }
  }
  const resolve: PlanHost['resolve'] = async (row, d, direction, req) => {
    if (d.kind !== 'action') return refuse('invalid')
    const kind = entryKinds.find(k => entryInfo(k).id === d.capabilityId)
    if (!kind || d.capabilityVersion !== 1) return refuse('unsupported-version')
    const info = entryInfo(kind)
    if (direction === 'submit') {
      const p = pending.get(d.id)
      if (!p || p.expires <= now()) return refuse('expired')
      if (
        p.owner !== owner(req.context) ||
        !same(p.diff, d) ||
        versionOf(await service.read(d.targetIds[0]), d.targetIds[0]) !== p.version
      )
        return refuse('conflict')
    } else if (direction === 'undo') {
      const receipt = await service.receipt(keyFor(d))
      if (
        !receipt ||
        !row.receipts.some(r => r.ref === keyFor(d)) ||
        receipt.caller !== req.context.callerId ||
        !same(receipt.diff, d) ||
        receipt.planId !== row.plan.planId ||
        receipt.revision !== row.plan.revision ||
        versionOf(await service.read(receipt.id), receipt.id) !== receipt.version
      )
        return refuse('conflict')
    }
    return success({ capability: info, targetIds: d.targetIds, crossMode: true })
  }
  function authorized(req: ExecutionRequest, d: ActionDiff, undo: boolean) {
    const check = req as AuthorizationCheck
    const a = check.args as
      | { direction?: string; planId?: string; revision?: number; diff?: ActionDiff }
      | undefined
    const c = req.confirmation
    if (
      req.signal.aborted ||
      !c ||
      req.context.mode === 'suggest' ||
      !a?.diff ||
      !same(d, a.diff) ||
      a.planId !== c.planId ||
      a.revision !== c.revision ||
      a.direction !== (undo ? 'undo' : 'submit') ||
      c.diffIds.length !== 1 ||
      c.diffIds[0] !== d.id ||
      c.risk !== d.risk ||
      JSON.stringify(c.targetIds) !== JSON.stringify(d.targetIds) ||
      check.capability?.id !== d.capabilityId
    )
      return false
    const g = host.authority.current(check)
    return (
      g.ok &&
      g.value.version === req.context.authorizationVersion &&
      g.value.callerId === req.context.callerId &&
      g.value.expiresAt > now() &&
      [req.context.scope, g.value.scope].every(
        s =>
          s.operations.includes('layout.crossMode') && checkScope(s, d.capabilityId, d.targetIds).ok
      )
    )
  }
  async function apply(
    d: ActionDiff,
    req: ExecutionRequest,
    beforeWrite?: () => Promise<void>
  ): Promise<Result<ActionEffect>> {
    const p = pending.get(d.id)
    if (!p || p.expires <= now()) return refuse('expired')
    if (active.has(d.id) || p.owner !== owner(req.context) || !same(p.diff, d))
      return refuse('conflict')
    if (!authorized(req, d, false)) return refuse('denied')
    active.add(d.id)
    let started = false,
      committed = false
    try {
      const { planId, revision } = req.confirmation!
      const target = d.targetIds[0]
      if (
        !(await host.confirm(
          {
            planId,
            revision,
            kind: p.kind,
            caller: req.context.callerId,
            target: d.targetIds.join(' · '),
            before: p.before,
            after: p.after,
            undo: false,
          },
          req.signal
        ))
      )
        return refuse('cancelled')
      if (versionOf(await service.read(target), target) !== p.version || pending.get(d.id) !== p)
        return refuse('conflict')
      if (beforeWrite) await beforeWrite()
      if (p.expires <= now() || pending.get(d.id) !== p) return refuse('expired')
      if (!authorized(req, d, false)) return refuse('denied')
      pending.delete(d.id)
      started = true
      let id = target,
        version = '',
        nextLibrary = ''
      if (p.kind === 'remove') {
        if ((await service.remove(id, p.version)) !== 1) return refuse('conflict')
        committed = true
        if ((await service.read(id)).managed_versions[id] !== undefined) return manual(d)
      } else {
        if (target === libraryTarget) {
          const result = await service.create(p.draft, p.version)
          if (result.duplicate_count) return refuse('conflict')
          id = result.managed_id
          version = result.managed_version
          nextLibrary = result.managed_library
          if (p.batch && !validVersion(nextLibrary)) return manual(d)
        } else version = await service.update(id, p.draft, p.version)
        committed = true
        if (!id || id === libraryTarget || !validVersion(version)) return manual(d)
        const lib = await service.read(id, 'check', p.kind)
        if (versionOf(lib, id) !== version) return manual(d)
        const icon = lib.changed.find(i => i.id === id)
        if (!icon) return manual(d)
        if (
          (p.kind === 'rename' && icon.name !== p.after) ||
          (p.kind === 'arguments' && (icon.launch_arguments ?? '') !== p.after) ||
          (p.kind === 'directory' && icon.working_directory !== p.after) ||
          (p.kind === 'icon' && icon.icon_text !== p.after) ||
          (p.kind === 'artwork' && icon.custom_icon_path !== p.after) ||
          (p.kind.startsWith('website') && icon.target_path !== p.draft.targetPath)
        )
          return manual(d)
      }
      if (d.recovery === 'none') return success({ diffId: d.id, state: 'applied' })
      const ref = keyFor(d)
      await service.receipt(ref, {
        planId,
        revision,
        caller: req.context.callerId,
        callId: req.callId,
        id,
        version,
        diff: d,
        restore: p.restore,
      })
      if (p.batch) {
        p.batch.version = nextLibrary
        p.batch.advance = true
      }
      return success({ diffId: d.id, state: 'applied', compensationRef: ref })
    } catch (e) {
      return !committed && conflict(e) ? refuse('conflict') : started ? manual(d) : refuse('failed')
    } finally {
      active.delete(d.id)
      if (started) host.changed(committed && (p.kind === 'import' || p.kind === 'websiteAdd'))
    }
  }
  async function compensate(
    ref: string,
    req: ExecutionRequest,
    beforeWrite?: () => Promise<void>
  ): Promise<Result<ActionEffect>> {
    const r = await service.receipt(ref)
    if (!r || ref !== keyFor(r.diff) || active.has(r.diff.id)) return refuse('missing')
    const d = r.diff
    const kind = entryKinds.find(k => entryInfo(k).id === d.capabilityId)
    const rollback =
      (req as AuthorizationCheck).args &&
      ((req as AuthorizationCheck).args as { direction: string }).direction === 'submit'
    if (
      !kind ||
      !entryInfo(kind).recoverable ||
      !authorized(req, d, !rollback) ||
      r.caller !== req.context.callerId ||
      r.planId !== req.confirmation?.planId ||
      r.revision !== req.confirmation.revision
    )
      return refuse('denied')
    if (!validVersion(r.version) || !r.id || r.id === libraryTarget) return refuse('invalid')
    if (kind === 'import' || kind === 'websiteAdd') {
      if (r.restore !== null || d.targetIds[0] !== libraryTarget) return refuse('invalid')
    } else {
      const allowed =
        kind === 'rename'
          ? ['displayName']
          : [
              'iconSource',
              'iconText',
              'iconColor',
              'iconTextColor',
              'generatedIconBase64',
              'websiteIconBase64',
              'customIconPath',
            ]
      if (
        !r.restore ||
        d.targetIds[0] !== r.id ||
        Object.keys(r.restore).some(k => !allowed.includes(k))
      )
        return refuse('invalid')
    }
    active.add(d.id)
    let started = false
    try {
      const lib = await service.read(r.id, r.restore ? 'edit' : 'remove')
      if (versionOf(lib, r.id) !== r.version) return refuse('conflict')
      const icon = lib.changed.find(i => i.id === r.id)!
      if (
        !rollback &&
        !(await host.confirm(
          {
            planId: r.planId,
            revision: r.revision,
            kind,
            caller: r.caller,
            target: r.id,
            before: icon.name,
            after:
              r.restore?.displayName ??
              (r.restore?.customIconPath || r.restore?.iconText || r.restore?.iconSource || ''),
            undo: true,
          },
          req.signal
        ))
      )
        return refuse('cancelled')
      const draft = r.restore ? await service.draft(icon) : null
      if (versionOf(await service.read(r.id), r.id) !== r.version) return refuse('conflict')
      if (beforeWrite) await beforeWrite()
      if (!authorized(req, d, !rollback)) return refuse('denied')
      started = true
      if (draft) {
        const v = await service.update(r.id, { ...draft, ...r.restore }, r.version)
        if (!validVersion(v) || versionOf(await service.read(r.id), r.id) !== v) return manual(d)
      } else if (
        (await service.remove(r.id, r.version)) !== 1 ||
        (await service.read(r.id)).managed_versions[r.id] !== undefined
      )
        return manual(d)
      await service.receipt(ref, null)
      return success({ diffId: d.id, state: 'restored' })
    } catch (e) {
      return conflict(e) ? refuse('conflict') : manual(d)
    } finally {
      active.delete(d.id)
      if (started) host.changed()
    }
  }
  const inspect: NonNullable<PlanHost['inspect']> = async (d, req, row) => {
    const unknown = { diffId: d.id, state: 'manual' as const, reason: 'partial' as const }
    const attempt = row?.approved?.[row.approved.length - 1]
    if (
      d.kind !== 'action' ||
      !row ||
      !attempt?.callId ||
      attempt.direction !== 'submit' ||
      !attempt.ids.includes(d.id)
    )
      return unknown
    const receipt = await service.receipt(keyFor(d))
    if (
      !receipt ||
      receipt.callId !== attempt.callId ||
      receipt.planId !== row.plan.planId ||
      receipt.revision !== row.plan.revision ||
      receipt.caller !== req.context.callerId ||
      !same(receipt.diff, d) ||
      !validVersion(receipt.version) ||
      versionOf(await service.read(receipt.id), receipt.id) !== receipt.version
    )
      return unknown
    return { diffId: d.id, state: 'applied', compensationRef: keyFor(d) }
  }
  const actions: ActionExecutor = { apply, compensate }
  return {
    register,
    inspect,
    actions,
    resolve,
    pick,
    launchInput,
    discard: (id: string) => {
      inputs.delete(id)
      pending.delete(id)
    },
    forget: (ref: string) =>
      ref.startsWith('entry-undo:entry-') ? service.receipt(ref, null) : Promise.resolve(undefined),
  }
}
export type EntryManager = ReturnType<typeof createEntryManager>
