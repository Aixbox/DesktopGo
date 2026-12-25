import { type ChangePlan, type GridMeasurement, type OperationContext } from '../contracts/index'
import { createWorkspace } from '../conversation/workspace'
import { resolveScope, type Inventory } from '../conversation/scope'
import { approve, selected } from '../conversation/approval'
import { planImpacts } from '../conversation/impacts'
import { observeSettings, type EffectsPort } from '../effects/index'
import { readPreferencePolicy, checkPreferenceWrite } from '../preferences/index'
import {
  desktopJournal,
  ensure,
  unwrap,
  findRecord,
  PlanError,
  type PlanRecord,
} from '../plans/journal'
import { checkUndoLayout, equal } from '../plans/layout'
import { confirmed } from '../plans/confirmation'
import { cliPlan } from '../plans/cli'
import { organize, type Environment, type LayoutRequest } from '../organizeService'
import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import { authorityFor, readLease, revoke, type Lease } from './access'
import { routes, registerPublic, drafts, reads } from './registry'
import { safeObject, visible } from './public'
import { publicValue } from '../runtime/privacy'

export type Envelope = { caller: string; command: string; input: Record<string, unknown> }
export type Host = {
  env: Environment
  port: EffectsPort
  measure: (inventory: Inventory) => Promise<GridMeasurement>
}
const keys = ['iconSize', 'titleLineCount', 'themeMode'] as const
const namespace = 'desktopgo.cli.v1:'
const controls = ['submit', 'undo', 'result', 'cancel']
function fields(input: Record<string, unknown>, allowed: string[]) {
  ensure(
    Object.keys(input).every(k => ['action', 'apiVersion', ...allowed].includes(k)),
    'invalid'
  )
}
function summary(plan: ChangePlan) {
  return selected(plan).map(d =>
    d.kind === 'setting'
      ? { key: d.key, before: d.saved, after: d.target, risk: d.risk }
      : { id: d.capabilityId, targets: d.targetIds, before: d.before, after: d.after, risk: d.risk }
  )
}
function allowed(plan: ChangePlan) {
  ensure(
    plan.context.source === 'cli' &&
      plan.context.sessionId === namespace + plan.context.taskId &&
      selected(plan).length > 0,
    'denied'
  )
  ensure(
    selected(plan).every(
      d =>
        d.risk === 'L2' &&
        d.recovery !== 'none' &&
        (d.kind === 'setting' ? keys.some(k => k === d.key) : drafts.includes(d.capabilityId))
    ),
    'confirmation-required'
  )
}
async function policy(row: PlanRecord, undo: boolean) {
  const { plan, preview } = row
  let actual = row
  const after = row.receipts.find(r => r.layout)?.layout
  if (undo && preview && after) {
    const { live, restored } = await checkUndoLayout(preview, after)
    if (restored) actual = { ...row, preview: { ...preview, original: live, draft: restored } }
  }
  unwrap(
    await checkPreferenceWrite(
      Number(plan.context.baseline.split(':')[0]),
      await planImpacts(plan, actual)
    )
  )
}
async function review(row: PlanRecord, lease: Lease, host: Host, undo: boolean) {
  const { plan } = row,
    context = plan.context
  allowed(plan)
  ensure(!row.backupRequired, 'confirmation-required')
  if ((!undo && plan.state === 'applied') || (undo && plan.state === 'undone')) return
  ensure(undo ? plan.state === 'applied' : plan.state === 'preview', 'conflict')
  const deadline = undo ? lease.expiresAt : Math.min(row.updatedAt + 900000, lease.expiresAt)
  const current = () => {
    lease.check()
    ensure(Date.now() < deadline, 'expired')
    return context
  }
  const verify = async () => {
    current()
    if (row.preview) {
      const state = host.env.current()
      ensure(
        state.launchpadGridViewMode === context.layoutMode && state.icons.every(visible),
        'conflict'
      )
      ensure((await identity(state.icons)) === context.baseline.split(':')[1], 'conflict')
    }
    await policy(row, undo)
    current()
    return true
  }
  await verify()
  for (const item of summary(plan)) {
    ensure(
      await confirmed(
        `DesktopGo CLI · PID ${lease.callerId.split(':')[1]} · ${undo ? '撤销（从后恢复到前）' : '应用'} · ${plan.planId} v${plan.revision}\n${JSON.stringify(item)}`,
        deadline
      ),
      'cancelled'
    )
    await verify()
  }
  ensure(equal(row, findRecord(await desktopJournal.read(), plan)), 'conflict')
  const result = await approve({
    plan,
    direction: undo ? 'undo' : 'submit',
    separate: [],
    current,
    verify,
    port: host.port,
    signal: new AbortController().signal,
    cliAuthority: until => authorityFor(lease, context, Math.min(until, deadline)),
  })
  if (!result.ok) throw new PlanError(result.reason)
  if (row.preview) host.env.refresh()
}
async function identity(icons: Inventory['icons']) {
  const bytes = new TextEncoder().encode(
    JSON.stringify(icons.map(i => [i.id, i.path, i.target_path, i.item_type]))
  )
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), v =>
    v.toString(16).padStart(2, '0')
  ).join('')
}
async function invoke(
  input: Envelope['input'],
  action: string,
  id: string,
  host: Host,
  lease: Lease
) {
  const listing = action === 'list',
    setting = id.startsWith('settings.'),
    grid = /^(group|folder|layout|widget)\./.test(id)
  const { icons, launchpadGridViewMode: mode } = host.env.current()
  const inventory: Inventory = {
    mode,
    icons: icons.filter(visible),
    layout: grid ? await readLayoutStrict(mode) : null,
  }
  if (grid) ensure(inventory.icons.length === icons.length, 'protected')
  const preferences = await readPreferencePolicy(),
    taskId = crypto.randomUUID(),
    baseline = `${preferences.revision}:${await identity(inventory.icons)}`
  const { context: base, reserved } = resolveScope(
    {
      choice: setting ? { kind: 'settings' } : { kind: 'all', layoutMode: mode },
      locked: true,
      suggest: false,
      web: false,
      generation: 1,
    },
    inventory,
    preferences,
    mode,
    namespace + taskId,
    taskId,
    baseline
  )
  const context: OperationContext = {
    ...base,
    source: 'cli',
    callerId: lease.callerId,
    scope: {
      ...base.scope,
      allowedIds: setting
        ? base.scope.allowedIds.filter(k => keys.some(key => key === k))
        : base.scope.allowedIds,
      operations: setting
        ? ['settings.query', 'settings.validate', 'settings.plan', 'settings.apply']
        : grid
          ? base.scope.operations.filter(op => routes.includes(op))
          : listing
            ? ['widget.query']
            : [id],
    },
  }
  const current = () => {
    lease.check()
    return true
  }
  const authority = authorityFor(lease, context)
  const settings = await observeSettings(host.port, setting ? keys : [], { baseline, revision: 1 })
  const ws = createWorkspace({
    context,
    inventory,
    authority,
    reserved,
    settings,
    current,
    measure: () => host.measure(inventory),
    change: () => {},
    ask: async () => {
      throw new PlanError('denied')
    },
    freshPolicy: async () => preferences.revision === (await readPreferencePolicy()).revision,
  })
  await registerPublic(ws.registry, authority, context, inventory, id)
  const catalog = ws.registry
    .list()
    .filter(c => !c.id.startsWith('assistant.') || c.id === 'assistant.selection')
    .map(c => {
      const unavailableReason =
        !routes.includes(c.id) || c.id === 'folder.rename'
          ? 'local-only'
          : c.id.startsWith('group.') && mode !== 'scroll'
            ? 'scroll-required'
            : c.unavailableReason
      return {
        ...c,
        unavailableReason,
        gap: unavailableReason
          ? unavailableReason === 'scroll-required'
            ? 'switch-to-scroll'
            : 'review-in-desktopgo'
          : null,
        requiresLocalConfirmation: drafts.includes(c.id),
        ...(c.id.startsWith('settings.') ? { keys } : {}),
      }
    })
  if (listing) {
    const query = String(input.query ?? '').toLowerCase(),
      cursor = Number(input.cursor ?? 0),
      limit = Number(input.limit ?? 100)
    ensure(
      Number.isInteger(cursor) &&
        cursor >= 0 &&
        Number.isInteger(limit) &&
        limit >= 1 &&
        limit <= 200,
      'invalid'
    )
    const all = catalog.filter(c =>
      [c.id, c.description, ...c.aliases].some(s => s.toLowerCase().includes(query))
    )
    return {
      items: all.slice(cursor, cursor + limit),
      total: all.length,
      nextCursor: cursor + limit < all.length ? cursor + limit : null,
    }
  }
  const cap = catalog.find(c => c.id === id)
  ensure(cap && !cap.unavailableReason, 'unavailable')
  if (grid) await ws.load(null)
  const request = {
    context,
    signal: new AbortController().signal,
    callId: crypto.randomUUID(),
    confirmation: null,
  }
  const call = { id, version: Number(input.version), args: input.args }
  unwrap(await ws.registry.validate(call, request))
  if (action === 'validate') {
    if (id === 'settings.plan' || id === 'settings.validate')
      unwrap(await ws.registry.execute({ ...call, id: 'settings.validate' }, request))
    return { valid: true }
  }
  const value = unwrap(await ws.registry.execute(call, request))
  lease.check()
  if (action === 'query') {
    ensure(publicValue(value, context.scope.protectedIds), 'protected')
    return { value: safeObject(value) }
  }
  const plan = ws.plan()
  ensure(plan, 'invalid')
  allowed(plan)
  const row = findRecord(await desktopJournal.read(), plan)
  await policy(row, false)
  lease.check()
  const changes = summary(plan)
  ensure(publicValue(changes, context.scope.protectedIds), 'protected')
  return { planId: plan.planId, revision: plan.revision, state: plan.state, changes }
}
export async function handleCli({ caller, command, input }: Envelope, host: Host) {
  ensure(input && typeof input === 'object' && !Array.isArray(input), 'invalid')
  if (command === 'call') ensure(input.apiVersion === 1, 'unsupported-version')
  const action = command === 'capabilities' ? 'list' : command === 'call' ? input.action : command
  ensure(typeof action === 'string', 'invalid')
  if (command === 'call' && action === 'revoke') {
    fields(input, [])
    revoke(caller)
    return { revoked: true }
  }
  if (command !== 'call' && command !== 'capabilities') {
    ensure(
      ['list', 'get', 'validate', 'preview', 'apply', 'restore', 'result', 'revoke'].includes(
        command
      ),
      'invalid'
    )
    const lease = readLease(caller)
    const output = await organize(
      { id: crypto.randomUUID(), action: command as LayoutRequest['action'], input },
      { ...host.env, lease }
    )
    lease.check()
    return output
  }
  if (controls.includes(action)) {
    fields(input, ['planId', 'revision'])
    ensure(typeof input.planId === 'string' && Number.isSafeInteger(input.revision), 'invalid')
    const lease = readLease(caller)
    const row = findRecord(await desktopJournal.read(), {
      planId: input.planId,
      revision: Number(input.revision),
    })
    ensure(row.plan.context.callerId === lease.callerId, 'missing')
    lease.check()
    if (action === 'submit' || action === 'undo') await review(row, lease, host, action === 'undo')
    const result = await cliPlan(
      action === 'cancel' ? 'revoke' : 'result',
      input.planId,
      lease.callerId
    )
    lease.check()
    return result
  }
  const id = action === 'list' ? 'catalog' : input.id
  ensure(typeof id === 'string', 'invalid')
  if (action === 'list') fields(input, ['query', 'cursor', 'limit'])
  else {
    fields(input, ['id', 'version', 'args'])
    ensure(routes.includes(id), 'unavailable')
    ensure(input.version === 1, 'unsupported-version')
    ensure(input.args && typeof input.args === 'object' && !Array.isArray(input.args), 'invalid')
    ensure(
      action === 'validate' ||
        (action === 'query' && reads.includes(id)) ||
        (action === 'preview' && drafts.includes(id)),
      'denied'
    )
  }
  const lease = readLease(caller)
  const result = await invoke(input, action, id, host, lease)
  lease.check()
  return result
}
