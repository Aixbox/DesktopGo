import { invoke } from '@tauri-apps/api/core'
import { compile } from '@earendil-works/pi-schema'
import { desktopEntries } from '../entries/service'
import { hiddenIcons, HIDDEN_ENTRY, HIDDEN_PATH } from '../../../../lib/hiddenIcons'
import {
  loadBuiltinIconCategories,
  loadCategorySnapshot,
  saveCategorySnapshot,
  type CategorySnapshot,
} from '../../../../lib/aiIconCategories'
import { createWebSettings } from '../../web/settings'
import {
  checkScope,
  refuse,
  success,
  type Authority,
  type CapabilityInfo,
  type ExecutionRequest,
  type OperationContext,
  type Result,
} from '../../contracts/index'
import type { ActionDiff, ActionEffect, ActionExecutor, PlanHost } from '../../plans/index'
import {
  categorySchema,
  key,
  planRules,
  same,
  transition,
  type CategoryCommand,
  type Patch,
} from './rules'
const validator = compile(categorySchema)

export const CATEGORY_TABLE = 'resources.categories'
export const categoryWrite: CapabilityInfo = {
  id: 'resources.categories.edit',
  version: 1,
  description: '修改全局名称分类规则，不移动图标 / Edit global name rules without moving icons',
  aliases: ['分类', 'merge', '纠正'],
  objectTypes: ['categoryTable', 'visibleIcon'],
  dependencies: [],
  risk: 'L2',
  previewable: true,
  recoverable: true,
}
export const visibilityWrite: CapabilityInfo = {
  id: 'resources.visibility.edit',
  version: 1,
  description: '本人验证后隐藏或恢复图标 / Hide or restore after local verification',
  aliases: ['隐藏', '恢复', 'unhide'],
  objectTypes: ['icon'],
  dependencies: [],
  risk: 'L4',
  previewable: true,
  recoverable: true,
}
export const targets = (cmd: CategoryCommand) => [CATEGORY_TABLE, ...('ids' in cmd ? cmd.ids : [])]
export function desktopCategoryPorts() {
  const web = createWebSettings()
  return {
    read: loadCategorySnapshot,
    builtins: loadBuiltinIconCategories,
    write: saveCategorySnapshot,
    invalidate: web.invalidate,
    access: hiddenIcons.snapshot,
    list: hiddenIcons.list,
    async selected(ids: readonly string[]) {
      const rows = []
      for (const id of ids) {
        const lib = await desktopEntries.read(id, 'remove')
        if (lib.changed.length !== 1 || lib.changed[0].id !== id || !lib.managed_versions[id])
          throw Error('conflict')
        rows.push({ ...lib.changed[0], hidden: false })
      }
      return rows
    },
    async visibility(id: string, hide: boolean, access: string) {
      // Do not enter the setupHide retry flow after approval. Verify again even for hide.
      if (hiddenIcons.snapshot().access !== access) throw Error('locked')
      return invoke<number>(hide ? 'hide_icons' : 'unhide_icons', { targets: [{ id }], access })
    },
    lock: hiddenIcons.lock,
    storage: localStorage as Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
    exclusive: <T>(fn: () => Promise<T>) => navigator.locks.request('desktopgo.web.categories', fn),
  }
}
type Ports = ReturnType<typeof desktopCategoryPorts>
type Body = { kind: 'rules'; patch: Patch; names: string[] } | { kind: 'visibility'; hide: boolean }
type RecordData = {
  owner: string
  diff: ActionDiff
  body: Body
  nonce: string
  applied?: string
  restored?: string
  writing?: { call: string; marker: string; undo: boolean; revision: number }
}
async function fingerprint(r: RecordData) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([r.owner, r.nonce, r.body, { ...r.diff, id: '' }])
  )
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return (
    'category-' + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('')
  )
}
const owner = ({ callerId, source, sessionId, taskId }: OperationContext) =>
  JSON.stringify([callerId, source, sessionId, taskId])
const validId = (id: string) => id !== HIDDEN_ENTRY && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
const storageKey = (id: string) => `desktopgo.ai.category.v1.${id}`
const capability = (b: Body) => (b.kind === 'rules' ? categoryWrite : visibilityWrite)

/** W02-only executor. Never expose actions, private descriptions or the journal to a tool. */
export function createCategoryService(authority: Authority, ports: Ports = desktopCategoryPorts()) {
  const save = (r: RecordData) => ports.storage.setItem(storageKey(r.diff.id), JSON.stringify(r))
  function get(id: string, context: OperationContext) {
    if (!/^category-[0-9a-f]{64}$/.test(id)) return null
    const raw = ports.storage.getItem(storageKey(id))
    if (!raw) return null
    const r: RecordData = JSON.parse(raw)
    return r.owner === owner(context) && r.diff.id === id ? r : null
  }
  async function draft(
    context: OperationContext,
    body: Body,
    targetIds: string[],
    before: string,
    after: string
  ) {
    const c = capability(body)
    const scope = checkScope(context.scope, c.id, targetIds)
    if (!scope.ok) return scope
    const diff: ActionDiff = {
      kind: 'action',
      id: '',
      capabilityId: c.id,
      capabilityVersion: c.version,
      risk: c.risk,
      dependsOn: [],
      preview: 'description',
      recovery: 'undo',
      targetIds,
      before,
      after,
    }
    const record = { owner: owner(context), body, diff, nonce: crypto.randomUUID() }
    diff.id = await fingerprint(record)
    save(record)
    return success(diff)
  }
  async function names(ids: readonly string[]) {
    if (!ids.length) return []
    const visible = ports.selected ? await ports.selected(ids) : await ports.list()
    return ids.map(id => {
      const item = visible.find(i => i.id === id)
      if (
        !validId(id) ||
        !item ||
        item.hidden !== false ||
        item.hiddenEntry ||
        item.path === HIDDEN_PATH ||
        !['shortcut', 'executable'].includes(item.item_type)
      )
        return ''
      return item.name.trim()
    })
  }
  async function plan(command: CategoryCommand, context: OperationContext) {
    if (!validator.check(command)) return refuse('invalid')
    const ids = targets(command)
    const scope = checkScope(context.scope, categoryWrite.id, ids)
    if (!scope.ok || context.mode === 'suggest') return refuse('denied')
    const products = await names(ids.slice(1))
    if (products.includes('')) return refuse('protected')
    const state = await ports.read()
    const result = planRules(state, await ports.builtins(), command, products)
    if (!result.ok) return refuse(result.reason)
    if (!result.value) return success(null)
    const patch = result.value
    const from =
      'category' in command && !('ids' in command) && command.op !== 'create'
        ? command.category
        : ''
    const to =
      'to' in command
        ? command.to
        : 'category' in command && command.op !== 'delete'
          ? command.category
          : ''
    return draft(
      context,
      { kind: 'rules', patch, names: products },
      ids,
      `${from} (${patch.rules.length})`,
      `${command.op}: ${to} (${patch.rules.length})`
    )
  }
  // The list IPC verifies the token in the native window both before and after enumeration.
  async function verified(id: string, hidden: boolean) {
    const access = ports.access().access
    if (!access || !validId(id)) return null
    const visible = hidden ? [] : await ports.list()
    const locked = await ports.list(access)
    const found = (hidden ? locked : visible).find(
      i =>
        i.hidden === hidden &&
        i.id === id &&
        !i.hiddenEntry &&
        i.item_type !== 'special' &&
        i.path !== HIDDEN_PATH
    )
    return found && (hidden || !locked.some(i => i.id === id)) && ports.access().access === access
      ? access
      : null
  }
  async function visibility(id: string, hide: boolean, context: OperationContext) {
    if (typeof hide !== 'boolean' || typeof id !== 'string') return refuse('invalid')
    if (context.mode === 'suggest' || !checkScope(context.scope, visibilityWrite.id, [id]).ok)
      return refuse('denied')
    if (!(await verified(id, !hide))) return refuse('protected')
    return draft(
      context,
      { kind: 'visibility', hide },
      [id],
      hide ? 'visible' : 'hidden',
      hide ? 'hidden' : 'visible'
    )
  }
  async function validate(r: RecordData, undo: boolean) {
    const { body, diff } = r
    if (body.kind === 'visibility') {
      const access = await verified(diff.targetIds[0], undo ? body.hide : !body.hide)
      return access ? success(access) : refuse('protected')
    }
    const builtins = new Map((await ports.builtins()).map(e => [key(e.name), e.category]))
    if (body.patch.rules.some(row => builtins.get(key(row.name)) !== row.builtin))
      return refuse('conflict')
    if (!same(await names(diff.targetIds.slice(1)), body.names)) return refuse('conflict')
    return transition(await ports.read(), body.patch, undo)
  }
  const resolve: PlanHost['resolve'] = async (_row, diff, direction, request) => {
    try {
      const r = get(diff.id, request.context)
      if (!r || !same(diff, r.diff) || (await fingerprint(r)) !== diff.id) return refuse('conflict')
      if (r.body.kind === 'visibility' && _row.plan.selectedDiffIds.length !== 1)
        return refuse('confirmation-required')
      if (direction !== 'inspect') {
        const result = await validate(r, direction === 'undo')
        if (!result.ok) return refuse(result.reason)
      }
      return success({ capability: capability(r.body), targetIds: r.diff.targetIds })
    } catch {
      return refuse('unavailable')
    }
  }
  function permitted(r: RecordData, request: ExecutionRequest) {
    const { context, confirmation } = request,
      c = capability(r.body),
      { targetIds } = r.diff
    if (
      request.signal.aborted ||
      context.mode === 'suggest' ||
      !confirmation ||
      confirmation.risk !== c.risk ||
      !confirmation.diffIds.includes(r.diff.id) ||
      !same([...targetIds].sort(), [...confirmation.targetIds].sort())
    )
      return false
    const grant = authority.current({
      ...request,
      capability: c,
      targetIds,
      args: (request as { args?: unknown }).args,
    })
    return (
      grant.ok &&
      grant.value.callerId === context.callerId &&
      grant.value.version === context.authorizationVersion &&
      grant.value.expiresAt > authority.now() &&
      checkScope(context.scope, c.id, targetIds).ok &&
      checkScope(grant.value.scope, c.id, targetIds).ok
    )
  }
  async function change(
    id: string,
    request: ExecutionRequest,
    diff?: ActionDiff,
    beforeWrite?: () => Promise<void>
  ): Promise<Result<ActionEffect>> {
    const undo = !diff
    let started = false
    try {
      return await ports.exclusive(async (): Promise<Result<ActionEffect>> => {
        const r = get(id, request.context)
        if (
          !r ||
          (await fingerprint(r)) !== id ||
          (diff && !same(diff, r.diff)) ||
          r.restored ||
          !!r.applied !== undo
        )
          return refuse('conflict')
        if (!permitted(r, request)) return refuse('denied')
        const check = await validate(r, undo)
        if (!check.ok) return refuse(check.reason)
        if (beforeWrite) await beforeWrite()
        if (!permitted(r, request)) return refuse('denied')
        const { body } = r
        if (body.kind === 'rules' && typeof check.value !== 'string') {
          for (const row of body.patch.rules) ports.invalidate(row.name)
          const next: CategorySnapshot = check.value
          next.lastChange = crypto.randomUUID()
          r.writing = {
            call: request.callId,
            marker: next.lastChange,
            undo,
            revision: next.revision + 1,
          }
          save(r)
          started = true
          // A lost IPC acknowledgement does not justify a retry. Check the CAS marker.
          await ports.write(next).catch(() => {})
          const actual = await ports.read()
          if (actual.lastChange !== next.lastChange)
            return refuse(actual.revision === next.revision ? 'failed' : 'conflict')
          if (!same(actual, { ...next, revision: next.revision + 1 })) return refuse('partial')
        } else if (body.kind === 'visibility' && typeof check.value === 'string') {
          const hide = undo ? !body.hide : body.hide
          const target = r.diff.targetIds[0]
          started = true
          if (
            (await ports.visibility(target, hide, check.value)) !== 1 ||
            !(await verified(target, hide))
          )
            return refuse('partial')
        } else return refuse('invalid')
        r[undo ? 'restored' : 'applied'] = request.callId
        save(r)
        return success({
          diffId: id,
          state: undo ? 'restored' : 'applied',
          compensationRef: undo ? undefined : id,
        })
      })
    } catch {
      return refuse(started ? 'partial' : 'unavailable')
    }
  }
  const actions: ActionExecutor = {
    apply: (diff, req, guard) => change(diff.id, req, diff, guard),
    compensate: (id, req, guard) => change(id, req, undefined, guard),
  }
  const inspect: NonNullable<PlanHost['inspect']> = async (diff, request, row) => {
    const r = get(diff.id, request.context)
    const call = row?.approved?.[row.approved.length - 1]?.callId ?? request.callId
    if (!r || !same(r.diff, diff) || (await fingerprint(r)) !== diff.id)
      return { diffId: diff.id, state: 'manual' }
    if (r.body.kind === 'rules') {
      const state = await ports.read()
      const attempt = r.writing
      if (
        attempt &&
        attempt.call === call &&
        attempt.marker === state.lastChange &&
        attempt.revision === state.revision
      ) {
        r[attempt.undo ? 'restored' : 'applied'] = call
        save(r)
        if (attempt.undo) return { diffId: diff.id, state: 'restored' }
      } else if (!r.applied && transition(state, r.body.patch, false).ok)
        return { diffId: diff.id, state: 'skipped' }
    }
    if (r.applied === call && !r.restored && (await validate(r, true)).ok)
      return { diffId: diff.id, state: 'applied', compensationRef: diff.id }
    return { diffId: diff.id, state: 'manual' }
  }
  return {
    plan,
    visibility,
    resolve,
    actions,
    inspect,
    names,
    ports,
    clear(id: string, context: OperationContext) {
      if (get(id, context)) ports.storage.removeItem(storageKey(id))
    },
    details(id: string, context: OperationContext) {
      const r = get(id, context)
      return r?.body.kind === 'rules' ? r.body.patch : null
    },
  }
}
export type CategoryService = ReturnType<typeof createCategoryService>
