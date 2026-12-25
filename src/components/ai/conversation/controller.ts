import type { ReactNode } from 'react'
import { emitTo } from '@tauri-apps/api/event'
import { hiddenIcons } from '../../../lib/hiddenIcons'
import { peekSetting } from '../../../lib/settingsStore'
import { usageSessionRef } from '../../../lib/aiUsage'
import { usageAccess } from '../../settings/aiUsage/ready'
import {
  LAUNCHPAD_LAYOUT_RESET_EVENT,
  readLayoutStrict,
} from '../../icon-grid/services/layoutStore'
import {
  checkScope,
  refuse,
  type Answer,
  type ChangePlan,
  type Clarification,
  type ConfirmationScope,
  type ExecutionRequest,
  type SettingKey,
} from '../contracts'
import { observeSettings, shortcuts, type Observations } from '../effects'
import { desktopEffectsPort } from '../effects/desktop'
import { createPlanCoordinator } from '../plans'
import { ensure, unwrap, desktopJournal, findRecord, PlanError } from '../plans/journal'
import { equal } from '../plans/layout'
import { readPreferencePolicy } from '../preferences'
import { connectLaunchpadPreview } from '../preview/client'
import { matches } from '../preview/protocol'
import type { PiControl, PiBinding } from '../piRuntime'
import { gridKeys, type SettingsSnapshot } from '../settings'
import {
  createWebHost,
  createWebSettings,
  type WebTask,
  type Category,
  type Candidate,
} from '../web'
import { reviewable } from '../web/verification'
import { identify } from '../web/evidence'
import { approve, scopeAuthority, selected } from './approval'
import { assistantConsumers } from './consumers'
import { confirmUnchanged } from './confirm'
import { assistantModules } from './extensions'
import {
  callerId,
  candidates,
  isLayout,
  resolveScope,
  settingsFor,
  type Choice,
  type Inventory,
  type Selection,
} from './scope'
import { createWorkspace, type Workspace } from './workspace'

const port = desktopEffectsPort(assistantConsumers)
const history = createPlanCoordinator({
  authority: scopeAuthority(() => undefined, 0),
  resolve: async () => refuse('denied'),
})
const webSettings = createWebSettings(),
  webHost = createWebHost(webSettings)
const empty: Selection = {
  choice: { kind: 'chat' },
  locked: false,
  suggest: false,
  web: false,
  generation: 1,
}
type Client = Awaited<ReturnType<typeof connectLaunchpadPreview>>
export type WebPanel = { task: WebTask; request: ExecutionRequest; categories: Category[] }
type State = {
  selection: Selection
  pending?: Choice
  options?: ReturnType<typeof candidates>
  optionsMode?: Inventory['mode']
  plan?: ChangePlan | null
  history: ChangePlan[]
  review?: 'submit' | 'undo'
  question?: Clarification
  web?: WebPanel
  busy: boolean
  error?: string
  active?: boolean
  protection?: number
  shown?: boolean
  extra?: ReactNode
  manual?: number
  noChange?: boolean
  progress?: string
  shortcuts?: Observations
}
export type Turn = {
  runtime: PiBinding
  taskType: string
  onControl: (control: PiControl) => void
  finish: (success: boolean) => Promise<void>
}
export function canContinue(selection: Selection, current: Selection) {
  return selection.generation === current.generation && equal(selection, current)
}
const visual = (plan: ChangePlan) => selected(plan).some(d => d.preview === 'live')
export function createConversation() {
  let state: State = { selection: empty, history: [], busy: false },
    session = '',
    epoch = 0
  const listeners = new Set<() => void>()
  function update(patch: Partial<State>) {
    state = { ...state, ...patch }
    listeners.forEach(fn => fn())
  }
  let workspace: Workspace | undefined,
    client: Client | undefined,
    settings: SettingsSnapshot | undefined
  let control: PiControl | undefined, answer: ((a: Answer) => void) | undefined
  let grant: AbortController | undefined,
    turn: AbortController | undefined,
    disposers: (() => void)[] = []
  let verify = async () => false
  function error(e: unknown) {
    update({ error: e instanceof PlanError ? e.reason : 'unavailable', review: undefined })
  }
  async function safely(job: () => Promise<unknown>) {
    if (state.busy) return
    update({ busy: true, error: undefined })
    try {
      await job()
    } catch (e) {
      error(e)
    } finally {
      update({ busy: false })
    }
  }
  function release() {
    epoch++
    grant?.abort()
    grant = undefined
    turn?.abort()
    turn = undefined
    control?.revoke()
    control = undefined
    answer = undefined
    if (state.web) {
      webHost.end(state.web.request.context.taskId)
      void state.web.task.flushUsage()
    }
    disposers.splice(0).forEach(dispose => dispose())
    workspace = undefined
    settings = undefined
    const last = client
    client = undefined
    void last?.dispose().catch(() => {})
    update({
      plan: null,
      review: undefined,
      question: undefined,
      active: false,
      web: undefined,
      protection: undefined,
      extra: undefined,
      manual: undefined,
      shown: false,
      progress: undefined,
      shortcuts: undefined,
      noChange: false,
    })
  }
  function choose(choice: Choice, changes: Partial<Selection> = {}) {
    release()
    update({
      selection: {
        ...state.selection,
        choice,
        web: false,
        ...changes,
        generation: state.selection.generation + 1,
      },
      pending: undefined,
      error: undefined,
      options: undefined,
    })
  }
  function entry(choice: Choice) {
    if (equal(choice, state.selection.choice)) return
    if (
      state.selection.locked ||
      state.active ||
      state.plan ||
      state.busy ||
      state.selection.choice.kind !== 'chat'
    ) {
      update({ pending: choice, review: undefined })
      return
    }
    choose(choice)
  }
  async function refresh() {
    const target = session
    if (!target) return
    const rows = unwrap(await history.history(target))
    if (target === session)
      update({
        history: rows
          .filter(r => r.plan.context.callerId === callerId)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map(r => r.plan),
      })
  }
  function switchSession(id: string) {
    if (session === id) return
    if (session) choose({ kind: 'chat' }, { locked: false })
    session = id
    update({ history: [] })
    void refresh().catch(error)
  }
  async function containers(modeHint?: Inventory['mode']) {
    const mode = modeHint ?? (await peekSetting('launchpadGridViewMode'))
    ensure(mode, 'missing')
    const layout = await readLayoutStrict(mode)
    update({ options: candidates({ mode, layout, icons: [] }), optionsMode: mode })
    return mode
  }
  function ask(question: Clarification, signal: AbortSignal, local = false) {
    return new Promise<Answer>((resolve, reject) => {
      if (signal.aborted || answer || (!local && !control?.clarify(question))) {
        reject(new Error('cancelled'))
        return
      }
      const close = () => {
        answer = undefined
        update({ question: undefined })
        signal.removeEventListener('abort', abort)
      }
      const abort = () => {
        close()
        reject(new Error('cancelled'))
      }
      signal.addEventListener('abort', abort, { once: true })
      answer = a => {
        if (a.taskId !== question.taskId || a.questionId !== question.questionId) return
        close()
        resolve(a)
      }
      update({ question })
    })
  }
  async function connect(ws: Workspace, scope: number) {
    const connection = await connectLaunchpadPreview({
      plans: ws.plans,
      snapshot: () => {
        ensure(settings)
        return settings
      },
      onPlan: next => {
        if (epoch !== scope) return
        update({ review: undefined, manual: next.revision })
        void ws.load(next, true).catch(error)
      },
      onDismiss: () => {
        if (epoch === scope) update({ shown: false, review: undefined })
      },
      onApply: ref => {
        if (epoch !== scope || !state.plan || !matches(state.plan, ref)) return
        if (state.active || state.pending) {
          void client?.show(ref).catch(error)
          return
        }
        update({ review: 'submit' })
      },
      onError: e => {
        if (epoch === scope) {
          update({ shown: false })
          error(e)
          void client?.clear().catch(() => {})
        }
      },
    })
    if (epoch !== scope) {
      await connection.dispose()
      throw new PlanError('cancelled')
    }
    client = connection
    return connection
  }
  async function show() {
    const plan = workspace?.plan()
    if (!plan || !visual(plan)) {
      await client?.clear()
      update({ shown: false })
      return
    }
    ensure(workspace)
    const bridge = client ?? (await connect(workspace, epoch))
    await bridge.show(plan)
    update({ shown: true })
  }
  async function prepare(
    selection: Selection,
    sessionId: string,
    taskId: string,
    restore?: ChangePlan,
    noWeb = false,
    english = false,
    instruction = ''
  ) {
    const scope = epoch,
      choice = selection.choice
    const live = () =>
      epoch === scope && session === sessionId && canContinue(selection, state.selection)
    ensure(live() && !state.pending, 'conflict')
    const plain = choice.kind === 'chat'
    const mode = plain ? 'paged' : await peekSetting('launchpadGridViewMode')
    ensure(mode, 'missing')
    const policy = plain
      ? { revision: 0, entries: [], hasLegacyRules: false, deleted: [], undoTopic: null }
      : await readPreferencePolicy()
    const keys: SettingKey[] = plain ? [] : [...new Set([...settingsFor(choice), ...gridKeys])]
    const version = {
      baseline: restore?.context.baseline ?? `${policy.revision}:${crypto.randomUUID()}`,
      revision: 1,
    }
    const snapshot = await observeSettings(port, keys, version)
    const inventory: Inventory = isLayout(choice)
      ? {
          mode: choice.layoutMode,
          layout: await readLayoutStrict(choice.layoutMode),
          icons: await hiddenIcons.list(),
        }
      : { mode, layout: null, icons: [] }
    if (choice.kind === 'all') {
      const groups = inventory.layout?.scrollGroups ?? []
      const matching = groups.filter(
        g =>
          g.name.trim() &&
          instruction.includes(g.name.trim()) &&
          groups.some(other => other.id !== g.id && other.name.trim() === g.name.trim())
      )
      if (matching.length) {
        update({
          options: matching.map(g => ({ id: g.id, label: `${g.name} · ${g.id}` })),
          optionsMode: inventory.mode,
        })
        throw new PlanError('conflict')
      }
    }
    const resolved = resolveScope(
      selection,
      inventory,
      policy,
      mode,
      sessionId,
      taskId,
      version.baseline
    )
    const context = restore?.context ?? resolved.context
    if (restore) {
      ensure(
        context.layoutMode === mode &&
          context.sessionId === sessionId &&
          context.callerId === callerId,
        'conflict'
      )
      const now = resolved.context.scope
      // Never restore a broader scope over newly protected or removed objects.
      for (const id of context.scope.allowedIds) {
        if (context.scope.protectedIds.includes(id)) continue
        ensure(!now.protectedIds.includes(id), 'protected')
      }
      if (isLayout(choice)) {
        const original = await desktopJournal.read().then(journal => findRecord(journal, restore))
        const draft = original.preview ?? original.suspended
        if (draft) ensure(equal(draft.original, inventory.layout), 'conflict')
      }
    }
    const modules = [...assistantModules].flatMap(module => {
      const scope = module.scope(choice)
      return scope ? [{ module, scope }] : []
    })
    if (!restore)
      for (const { scope } of modules)
        context.scope = {
          allowedIds: [...context.scope.allowedIds, ...scope.allowedIds],
          operations: [...context.scope.operations, ...scope.operations],
          protectedIds: [...context.scope.protectedIds, ...scope.protectedIds],
        }
    ensure(live(), 'cancelled')
    grant = new AbortController()
    const signal = grant.signal
    const valid = () => live() && !signal.aborted && !state.pending
    const authority = scopeAuthority(
      () => (valid() ? ws.context() : undefined),
      Date.now() + 30 * 60 * 1000
    )
    const ws: Workspace = createWorkspace({
      context,
      authority,
      inventory,
      settings: snapshot,
      reserved: resolved.reserved,
      current: valid,
      ask,
      measure: async (draft, ref) => {
        ensure(valid(), 'cancelled')
        const bridge = client ?? (await connect(ws, scope))
        return bridge.measure(draft, ref)
      },
      change: plan => {
        if (valid())
          update({ plan, review: undefined, protection: context.scope.protectedIds.length })
      },
    })
    settings = snapshot
    workspace = ws
    const identity = (icons: Inventory['icons']) =>
      icons.map(i => [i.id, i.name, i.item_type]).sort((a, b) => a[0].localeCompare(b[0]))
    verify = async () =>
      valid() &&
      (plain ||
        ((await readPreferencePolicy()).revision === policy.revision &&
          equal(snapshot, await observeSettings(port, keys, version)) &&
          (!isLayout(choice) ||
            (equal(inventory.layout, await readLayoutStrict(inventory.mode)) &&
              equal(identity(inventory.icons), identity(await hiddenIcons.list()))))))
    for (const { module } of modules)
      disposers.push(
        module.register(ws.registry, structuredClone(context), signal, extra => {
          if (valid()) update({ extra })
        })
      )
    await ws.load(
      restore?.state === 'cancelled' ? unwrap(await ws.plans.reopen(restore)) : (restore ?? null),
      true
    )
    if (selection.web && !selection.suggest && isLayout(choice) && !noWeb) {
      const categories: Category[] = (inventory.layout?.scrollGroups ?? [])
        .filter(g => checkScope(context.scope, 'web.lookup', [g.id]).ok)
        .map(g => ({ id: g.id, name: g.name, destinationId: g.id }))
      const items: Candidate[] = inventory.icons.flatMap(i => {
        if (
          !checkScope(context.scope, 'web.lookup', [i.id]).ok ||
          i.launch_arguments ||
          !(
            i.item_type === 'executable' ||
            (i.item_type === 'shortcut' && /\.exe$/i.test(i.target_path))
          )
        )
          return []
        const candidate: Candidate = {
          objectId: i.id,
          name: i.name,
          visibility: 'unverified',
          application: true,
        }
        if (!reviewable(candidate)) return []
        return [candidate]
      })
      // A display name alone is not proof of public identity. Keep this local
      // verification separate from W06's exact recipient/query authorization.
      const options = items.flatMap(item => {
        const product = identify({ ...item, visibility: 'public-app' })
        return product
          ? [
              {
                id: item.objectId,
                label: `${item.name} · ${product.vendor} · ${product.hosts[0]} (${item.objectId})`,
              },
            ]
          : []
      })
      if (options.length && webSettings.config().mode !== 'off') {
        const response = await ask(
          {
            taskId,
            questionId: crypto.randomUUID(),
            prompt: english
              ? 'Verify public applications (not search approval)'
              : '核实公开软件身份（不代表允许查询）',
            candidateIds: options.map(o => o.id),
            options,
            multiple: true,
            allowSkip: true,
            allowText: false,
          },
          turn?.signal ?? signal,
          true
        )
        for (const item of items)
          if (options.some(o => o.id === item.objectId)) {
            if (response.kind === 'select' && response.optionIds.includes(item.objectId))
              item.visibility = 'public-app'
            else item.skip = true
          }
      }
      await client?.clear()
      ensure(valid() && (await verify()), 'conflict')
      const task = await webHost.begin({
        context,
        purpose: 'organize',
        noWeb,
        english,
        items,
        categories,
        sessionRef: await usageSessionRef(sessionId),
        signal,
        current: s => valid() && equal(s, ws.context()),
        usage: usageAccess.port,
      })
      ensure(valid(), 'cancelled')
      disposers.push(ws.registry.register(task.capability))
      update({
        web: {
          task,
          categories,
          request: { context, signal, callId: crypto.randomUUID(), confirmation: null },
        },
      })
    }
    return ws
  }
  async function begin(
    sessionId: string,
    id: string,
    controller: AbortController,
    selection: Selection,
    instruction: string,
    english = false
  ): Promise<Turn> {
    ensure(
      !state.busy &&
        !state.pending &&
        !state.review &&
        canContinue(selection, state.selection) &&
        sessionId === session,
      'conflict'
    )
    ensure(await usageAccess.ready(), 'unavailable')
    if (
      !workspace?.plan() ||
      workspace.plan()?.state !== 'preview' ||
      state.plan?.state !== 'preview'
    )
      release()
    const scope = epoch
    turn = controller
    update({ active: true, error: undefined, noChange: false, progress: undefined })
    try {
      if (workspace) {
        await client?.clear()
        ensure(await verify(), 'conflict')
        update({ shown: false })
      }
      const noWeb =
        /不要联网|不联网|别联网|离线|只排版|仅排版|只改设置|no web|offline|do not search|layout only/i.test(
          instruction
        )
      const ws =
        workspace ??
        (await prepare(selection, sessionId, id, undefined, noWeb, english, instruction))
      controller.signal.throwIfAborted()
      ensure(scope === epoch, 'cancelled')
      if (noWeb) state.web?.task.stop()
      const runtime = ws.bind(instruction)
      return {
        runtime,
        taskType: isLayout(selection.choice)
          ? 'layout'
          : selection.choice.kind === 'chat'
            ? 'chat'
            : 'settings',
        onControl: c => {
          control = c
        },
        async finish(success) {
          runtime.continuation?.forget()
          if (scope !== epoch) return
          control = undefined
          turn = undefined
          update({ active: false })
          if (!success || controller.signal.aborted) {
            state.web?.task.stop()
            await client?.clear()
            update({ shown: false })
            return
          }
          if (
            !ws.plan() &&
            state.progress &&
            /^(group\.(?!query)|settings\.plan|layout\.arrange|folder\.create)/.test(
              state.progress
            ) &&
            !state.error
          )
            update({ noChange: true })
          await show()
          await refresh()
        },
      }
    } catch (e) {
      if (scope === epoch) {
        release()
        error(e)
        if (isLayout(selection.choice) && !state.options)
          void containers(selection.choice.layoutMode).catch(error)
      }
      throw e
    }
  }
  async function toggle(id: string) {
    const plan = state.plan
    ensure(plan && workspace && !state.pending, 'conflict')
    const row = findRecord(await desktopJournal.read(), plan)
    const ids = row.atomicGroups?.find(g => g.includes(id)) ?? [id]
    await workspace.patch(plan.selectedDiffIds.includes(id) ? { deselect: ids } : { select: ids })
    await show()
  }
  async function review(direction: 'submit' | 'undo') {
    const plan = state.plan
    ensure(plan && !state.pending && !state.active, 'conflict')
    if (direction === 'submit' && visual(plan)) {
      if (!client?.isReady(plan)) await show()
      ensure(client?.isReady(plan) && client, 'unavailable')
      await client.requestApply(plan)
    } else update({ review: direction })
  }
  async function confirm(plan: ChangePlan, scopes: ConfirmationScope[]) {
    const direction = state.review
    ensure(
      direction && !state.pending && state.plan === plan && plan.context.sessionId === session,
      'conflict'
    )
    update({ review: undefined })
    await client?.clear()
    update({ shown: false })
    const scope = epoch,
      abort = new AbortController()
    grant?.signal.addEventListener('abort', () => abort.abort(), { once: true })
    const result = await approve({
      plan,
      direction,
      separate: scopes,
      port,
      current: () =>
        scope === epoch && !state.pending && state.plan === plan ? plan.context : undefined,
      signal: abort.signal,
      verify: direction === 'undo' ? async () => true : verify,
    })
    if (scope !== epoch) return
    const latest = unwrap(await history.get(plan))
    update({ plan: latest, error: result.ok ? undefined : result.reason })
    if (
      !result.ok &&
      selected(plan).some(d => d.kind === 'setting' && shortcuts.some(k => k === d.key))
    )
      update({ shortcuts: await port.read(shortcuts) })
    if (
      selected(plan).some(d => d.kind === 'action') &&
      ['applied', 'undone', 'partial', 'failed'].includes(latest.state)
    )
      await emitTo('main', LAUNCHPAD_LAYOUT_RESET_EVENT, { placeNewIcons: false })
    await refresh()
  }
  async function reopen(plan: ChangePlan) {
    ensure(
      plan.context.sessionId === session && plan.context.callerId === callerId && !state.active,
      'denied'
    )
    release()
    const latest = unwrap(await history.get(plan))
    if (!['preview', 'cancelled'].includes(latest.state)) {
      update({ plan: latest })
      return
    }
    const ctx = latest.context
    const row = findRecord(await desktopJournal.read(), latest)
    const mode = row.preview?.mode ?? row.suspended?.mode ?? ctx.layoutMode
    const choice: Choice = ctx.scope.operations.includes('layout.arrange')
      ? ctx.containerId
        ? {
            kind: ctx.selectedIds.length ? 'selection' : 'background',
            source: ctx.source,
            layoutMode: mode,
            containerId: ctx.containerId,
            selectedIds: ctx.selectedIds,
            entryId: crypto.randomUUID(),
          }
        : { kind: 'all', layoutMode: mode }
      : { kind: 'settings' }
    choose(choice, { locked: ctx.locked })
    ensure(
      (await readPreferencePolicy()).revision === Number(ctx.baseline.split(':')[0]),
      'conflict'
    )
    await prepare(state.selection, session, ctx.taskId, latest)
    await show()
  }
  return {
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    get: () => state,
    accepts(text: string) {
      if (state.pending || state.busy || state.review) {
        update({ error: 'conflict' })
        return false
      }
      const choice = state.selection.choice
      if (
        choice.kind === 'chat' &&
        /整理|图标|分组|侧栏|文件夹|排版|这里|这些|\b(organize|icons?|sidebar|folders?)\b/i.test(
          text
        )
      ) {
        update({ error: 'missing' })
        void containers().catch(error)
        return false
      }
      return true
    },
    entry,
    choose,
    release,
    switchSession,
    begin,
    safely,
    containers,
    show,
    toggle,
    confirm,
    review,
    reopen,
    error,
    update,
    answer: (a: Answer) => answer?.(a),
    steer(text: string, excludeIds: string[] = []) {
      return control?.steer(crypto.randomUUID(), text, excludeIds) ?? false
    },
    async dismiss() {
      update({ review: undefined, shown: false })
      await client?.clear()
      if (state.plan?.state === 'preview' && workspace)
        update({ plan: unwrap(await workspace.plans.cancel(state.plan)) })
      await refresh()
      workspace = undefined
    },
    async remember(name: string, category: Category) {
      const panel = state.web
      ensure(panel?.task.live() && panel, 'cancelled')
      unwrap(await webSettings.remember(name, category.name, panel.task.user))
    },
    async adopt(groups: { targetId: string; itemIds: string[] }[]) {
      const panel = state.web
      ensure(panel && workspace && panel.task.live() && !state.review && !state.active, 'cancelled')
      await client?.clear()
      ensure(await verify(), 'conflict')
      unwrap(
        await workspace.registry.execute(
          { id: 'group.plan', version: 1, args: { source: 'list', groups } },
          { ...panel.request, callId: crypto.randomUUID() }
        )
      )
      await show()
    },
    async clear(id: string, message: string, unchanged: () => boolean) {
      if (state.busy || state.active || state.review) return false
      const token = epoch
      const current = () => token === epoch && unchanged() && !state.active && !state.review
      const read = async () => unwrap(await history.history(id))
      update({ busy: true })
      try {
        if (!(await confirmUnchanged(message, await read(), read, current)) || !current())
          return false
        unwrap(await history.clear(id, true))
        if (id === session) release()
        return true
      } finally {
        update({ busy: false })
      }
    },
  }
}
export type Conversation = ReturnType<typeof createConversation>
