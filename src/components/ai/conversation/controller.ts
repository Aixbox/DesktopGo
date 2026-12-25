import type { State } from './state'
export type { WebPanel } from './state'
import { emitTo } from '@tauri-apps/api/event'
import { readClassification } from './classification'
import { loadCategorySnapshot } from '../../../lib/aiIconCategories'
import { requestInventory, watchInventory } from './inventory'
import { webForbidden, questionMemory } from './history'
import { peekSetting } from '../../../lib/settingsStore'
import { usageSessionRef } from '../../../lib/aiUsage'
import { usageAccess } from '../../settings/aiUsage/ready'
import {
  LAUNCHPAD_LAYOUT_RESET_EVENT,
  readLayoutStrict,
} from '../../icon-grid/services/layoutStore'
import {
  refuse,
  type Answer,
  type ChangePlan,
  type Clarification,
  type ConfirmationScope,
  type SettingKey,
} from '../contracts'
import { createDesktopSettingsHost } from '../effects/wallpaperHost'
import { shortcuts } from '../effects'
import { desktopEffectsPort } from '../effects/desktop'
import { createPlanCoordinator } from '../plans'
import { ensure, unwrap, desktopJournal, findRecord, PlanError } from '../plans/journal'
import { equal } from '../plans/layout'
import { readPreferencePolicy } from '../preferences'
import { checkOriginal, rememberGuard, protectedTopic } from './impacts'
import { connectLaunchpadPreview } from '../preview/client'
import { matches } from '../preview/protocol'
import type { PiControl, PiBinding } from '../piRuntime'
import { gridKeys, type SettingsSnapshot } from '../settings'
import { createWebHost, createWebSettings, type Category } from '../web'
import { classificationCommand, confirmWebCandidates } from './webCandidates'
import { previousChoice, validateRestore } from './reopen'
import { prepareResources, taskInventory, versionPipeline } from './resourceScope'
import {
  attachResources,
  resourceAction,
  resourceServices,
  type ResourceBinding,
} from './resources'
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
import {
  createWorkspace,
  type Workspace,
  prepareProduct,
  wantsBackup,
  pinBackup,
  groupingDefault,
} from './workspace'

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
export type Turn = {
  runtime: PiBinding
  historyIds: readonly string[]
  taskType: string
  onControl: (control: PiControl) => void
  finish: (success: boolean) => Promise<void>
}
export function canContinue(selection: Selection, current: Selection) {
  return selection.generation === current.generation && equal(selection, current)
}
const visual = (plan: ChangePlan) => selected(plan).some(d => d.preview === 'live')
export function createConversation() {
  const memory = questionMemory()
  let desktop: ReturnType<typeof createDesktopSettingsHost> | undefined
  let state: State = { selection: empty, history: [], busy: false },
    session = '',
    epoch = 0
  let originalGeneration: number | undefined
  let resources: ResourceBinding | undefined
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
  let removeWeb: (() => void) | undefined
  function closeWeb() {
    if (state.web) {
      const { task, request } = state.web
      task.stop()
      webHost.end(request.context.taskId)
      void task.flushUsage()
      removeWeb?.()
      removeWeb = undefined
      update({ web: undefined })
    }
  }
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
  function release(preserveTurn = false) {
    if (!preserveTurn) memory.clear()
    epoch++
    grant?.abort()
    grant = undefined
    turn?.abort()
    turn = undefined
    control?.revoke()
    control = undefined
    answer = undefined
    closeWeb()
    disposers.splice(0).forEach(dispose => dispose())
    resources?.dispose()
    resources = undefined
    desktop?.dispose()
    desktop = undefined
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
      product: undefined,
      resources: undefined,
      services: undefined,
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
        original: false,
        replaceDock: false,
        categories: false,
        product: choice === state.selection.choice ? state.selection.product : undefined,
        destinationId:
          choice === state.selection.choice ? state.selection.destinationId : undefined,
        related: choice === state.selection.choice ? state.selection.related : undefined,
        ...changes,
        generation: state.selection.generation + 1,
      },
      pending: undefined,
      error: undefined,
      options: undefined,
      destinations: undefined,
      webConsumed: false,
      adopted: undefined,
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
    choose(choice, { locked: choice.kind === 'versions' || choice.kind === 'resources' })
  }
  async function refresh() {
    const target = session
    if (!target) return
    const rows = unwrap(await history.history(target))
    if (target === session)
      update({
        history: rows
          .filter(r => r.plan.context.callerId === callerId && r.plan.context.source !== 'scene')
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
      plans:
        state.selection.product === 'scenes'
          ? {
              ...ws.plans,
              edit: async () => refuse('denied'),
              revise: async () => refuse('denied'),
            }
          : ws.plans,
      image: desktop?.image,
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
    const plain = choice.kind === 'chat' && !selection.product
    const mode = plain ? 'paged' : await peekSetting('launchpadGridViewMode')
    ensure(mode, 'missing')
    const policy = plain
      ? { revision: 0, entries: [], hasLegacyRules: false, deleted: [], undoTopic: null }
      : await readPreferencePolicy()
    const keys: SettingKey[] =
      choice.kind === 'chat' || choice.kind === 'resources'
        ? []
        : [
            ...new Set([
              ...settingsFor(choice, selection.product),
              ...(selection.related ?? []),
              ...gridKeys,
            ]),
          ]
    const version = {
      baseline:
        restore?.context.baseline ??
        `${policy.revision}:${selection.backup || wantsBackup(instruction) ? 'zip:' : ''}${crypto.randomUUID()}`,
      revision: 1,
    }
    const { inventory, projection } = await taskInventory(choice, mode, live)
    if (projection) {
      if (restore) ensure(restore.context.baseline.endsWith(`:${inventory.identity}`), 'conflict')
      else {
        version.baseline += `:${inventory.identity}`
      }
    }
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
    if (restore) await validateRestore(restore, resolved.context, choice, inventory)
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
    const expiresAt = Date.now() + 30 * 60 * 1000
    const valid = () => live() && !signal.aborted && !state.pending && Date.now() < expiresAt
    const freshPolicy = async () =>
      plain || (valid() && equal(policy, await readPreferencePolicy()) && valid())
    const setup = await prepareResources(selection, context, inventory, policy, valid)
    ensure(valid(), 'cancelled')
    if (projection)
      disposers.push(
        watchInventory(() => {
          if (live() && !signal.aborted) {
            closeWeb()
            memory.clear()
            grant?.abort()
            turn?.abort()
            control?.revoke()
            update({ error: 'conflict', review: undefined, shown: false })
            void client?.clear().catch(error)
          }
        })
      )
    const authority = scopeAuthority(
      () => (valid() ? (resources?.context() ?? ws.context()) : undefined),
      expiresAt
    )
    const scopeId = JSON.stringify([callerId, sessionId, taskId, selection.generation, scope])
    const host = createDesktopSettingsHost(assistantConsumers, {
      ...version,
      scopeId,
      current: () =>
        valid() ? { ...version, scopeId, authorized: [], allowOriginal: selection.original } : null,
    })
    desktop = host
    signal.addEventListener('abort', host.dispose, { once: true })
    if (selection.original && keys.includes('launchpadBackgroundImage')) {
      ensure(originalGeneration !== selection.generation, 'expired')
      originalGeneration = selection.generation
      await checkOriginal(policy.revision, valid)
      ensure(await host.requestOriginal(), 'unavailable')
      await checkOriginal(policy.revision, valid)
    }
    const snapshot = await host.observe(keys)
    if (projection)
      ensure(snapshot.effective?.showHiddenIconsEntry === projection.hidden, 'conflict')
    const local =
      isLayout(choice) && !protectedTopic(policy, 'categories')
        ? await readClassification(inventory, context)
        : undefined
    ensure(valid(), 'cancelled')
    const measure: import('../plans').LayoutPipeline['measure'] = async (draft, ref) => {
      ensure(valid(), 'cancelled')
      const bridge = client ?? (await connect(ws, scope))
      return bridge.measure(draft, ref)
    }
    const ws: Workspace = createWorkspace({
      pipeline: setup?.read
        ? versionPipeline(setup.read, measure, !!selection.replaceDock, policy)
        : undefined,
      freshPolicy,
      classification: local?.classification,
      destinationId: selection.destinationId,
      context,
      authority,
      inventory,
      settings: snapshot,
      reserved: resolved.reserved,
      current: valid,
      ask,
      measure,
      change: plan => {
        if (valid())
          update({ plan, review: undefined, protection: context.scope.protectedIds.length })
      },
    })
    settings = snapshot
    workspace = ws
    if (setup) {
      resources = attachResources(
        ws,
        setup,
        authority,
        signal,
        valid,
        inventory.icons
          .filter(i => context.selectedIds.includes(i.id))
          .map(({ id, name }) => ({ id, name })),
        panel => update({ resources: panel })
      )
      update({ services: resources.services })
    }
    verify = async () =>
      valid() &&
      (plain ||
        ((await freshPolicy()) &&
          equal(snapshot, await host.observe(keys)) &&
          (!resources ||
            ((await peekSetting('launchpadGridViewMode')) === mode &&
              (await resources.before()))) &&
          (choice.kind !== 'versions' ||
            (!!projection &&
              (await requestInventory(projection)).identity === inventory.identity &&
              equal(inventory.layout, await readLayoutStrict(inventory.mode)))) &&
          (!isLayout(choice) ||
            (equal(inventory.layout, await readLayoutStrict(inventory.mode)) &&
              projection !== undefined &&
              (await requestInventory(projection)).identity === inventory.identity &&
              (!local || (await loadCategorySnapshot()).revision === local.revision)))))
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
    if (selection.product) {
      const product = await prepareProduct({
        kind: selection.product,
        ws,
        authority,
        inventory,
        policy,
        settings: snapshot,
        host,
        signal,
        valid,
        verify,
        english,
        web: () => state.web?.task,
        show,
        showScene: async ref => {
          ensure(valid(), 'cancelled')
          await (client ?? (await connect(ws, scope))).show(ref)
        },
        clearPreview: async () => {
          await client?.clear()
        },
        notify: () => {
          if (valid()) update({})
        },
      })
      ensure(valid(), 'cancelled')
      ws.setProduct(product)
      disposers.push(product.dispose)
      update({ product })
    }
    if (
      !restore &&
      selection.web &&
      !state.webConsumed &&
      !selection.suggest &&
      isLayout(choice) &&
      !noWeb &&
      local
    ) {
      update({ webConsumed: true })
      const categories = local.categories
      const items = await confirmWebCandidates(
        inventory,
        context,
        english,
        webSettings.config().mode !== 'off',
        turn?.signal ?? signal,
        ask
      )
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
      removeWeb = ws.registry.register(task.capability)
      update({
        lookupOnly: /只查|仅查|不移动|不动布局|lookup only|no moves?/i.test(instruction),
        web: {
          task,
          categories,
          request: { context, signal, callId: crypto.randomUUID(), confirmation: null },
        },
      })
    }
    if (isLayout(choice)) {
      const pref = await groupingDefault(policy).catch(() => null)
      if (pref)
        ws.setPreference(
          `Grouping default: ${pref}. Explicit requests override defaults, never protection.`
        )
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
        !resources?.busy() &&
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
      release(true)
    closeWeb()
    const scope = epoch
    turn = controller
    update({ active: true, error: undefined, noChange: false, progress: undefined })
    try {
      if (workspace) {
        if (state.plan && wantsBackup(instruction)) await pinBackup(state.plan)
        await client?.clear()
        ensure(await verify(), 'conflict')
        update({ shown: false })
      }
      const noWeb = webForbidden(instruction)
      if (noWeb && selection.web) update({ webConsumed: true })
      const ws =
        workspace ??
        (await prepare(selection, sessionId, id, undefined, noWeb, english, instruction))
      controller.signal.throwIfAborted()
      ensure(scope === epoch, 'cancelled')
      if (noWeb) state.web?.task.stop()
      const runtime = ws.bind(instruction)
      return {
        runtime,
        historyIds: ws.historyIds(),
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
            if (resources || state.product) {
              release()
              return
            }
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
    ensure(!grant?.signal.aborted, 'cancelled')
    const port = desktop?.port ?? desktopEffectsPort(assistantConsumers)
    if (
      !desktop &&
      selected(plan).some(
        d =>
          d.kind === 'setting' &&
          ['launchpadBackgroundImage', 'launchpadBackgroundSource'].includes(d.key)
      )
    )
      return update({ error: 'wallpaperExpired' })
    const result = await approve({
      resources: state.product?.search ?? state.services?.ports(plan),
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
    resources?.settle(result)
    if (
      !result.ok &&
      selected(plan).some(d => d.kind === 'setting' && shortcuts.some(k => k === d.key))
    )
      update({ shortcuts: await port.read(shortcuts) })
    if (
      selected(plan).some(
        d =>
          d.kind === 'action' &&
          !/^(entry\.|resources\.categories|library\.(?!apply))/.test(d.capabilityId)
      ) &&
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
    if (
      state.plan?.planId === plan.planId &&
      state.plan.revision === plan.revision &&
      state.plan.state === 'applied' &&
      desktop
    )
      return
    release()
    const latest = unwrap(await history.get(plan))
    if (latest.diffs.some(d => d.kind === 'action' && d.capabilityId.startsWith('search.'))) {
      ensure(
        latest.diffs.every(d => d.kind === 'action' && d.capabilityId === 'search.save'),
        'expired'
      )
      choose({ kind: 'chat' }, { product: 'search' })
      await prepare(state.selection, session, latest.context.taskId, latest)
      return
    }
    if (!['preview', 'cancelled'].includes(latest.state)) {
      if (resourceAction(latest)) {
        const auth = scopeAuthority(
          () => (state.plan === latest && !state.pending ? latest.context : undefined),
          Date.now() + 1800000
        )
        update({ services: resourceServices(auth) })
      }
      update({ plan: latest })
      return
    }
    const ctx = latest.context
    ensure(!resourceAction(latest), 'expired')
    choose(...(await previousChoice(latest)))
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
    memory,
    accepts(text: string) {
      if (state.pending || state.busy || state.review) {
        update({ error: 'conflict' })
        return false
      }
      const choice = state.selection.choice
      if (
        choice.kind === 'chat' &&
        !state.selection.product &&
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
    async openResources(kind: 'resources' | 'versions') {
      const layoutMode = await peekSetting('launchpadGridViewMode')
      ensure(layoutMode, 'missing')
      choose(
        kind === 'versions'
          ? {
              kind,
              source: 'chat',
              layoutMode,
              containerId: `library:${layoutMode}`,
              selectedIds: [],
            }
          : { kind, source: 'chat', layoutMode, containerId: null, selectedIds: [] }
      )
    },
    async localProduct(english: boolean) {
      ensure(!state.active && !state.review && session && state.selection.product, 'conflict')
      release()
      await prepare(state.selection, session, crypto.randomUUID(), undefined, false, english)
    },
    async localResources() {
      release()
      await prepare(state.selection, session, crypto.randomUUID())
    },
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
    async destinations() {
      const selection = state.selection
      const layout = await readLayoutStrict('scroll')
      ensure(state.selection === selection && 'selectedIds' in selection.choice, 'conflict')
      const ids: readonly string[] = selection.choice.selectedIds
      const groups = layout?.scrollGroups ?? []
      update({
        destinations: candidates({ layout, mode: 'scroll', icons: [] }).filter(
          o => !groups.find(g => g.id === o.id)?.itemIds.some(id => ids.includes(id))
        ),
      })
    },
    steer(text: string, excludeIds: string[] = []) {
      memory.clear()
      if (wantsBackup(text)) {
        const choice = state.selection.choice
        choose(choice, { backup: true })
        update({ error: 'confirmation-required' })
        return false
      }
      if (webForbidden(text) || excludeIds.length) closeWeb()
      return control?.steer(crypto.randomUUID(), text, excludeIds) ?? false
    },
    async dismiss() {
      update({ review: undefined, shown: false })
      await client?.clear()
      if (state.plan?.state === 'preview' && workspace)
        update({ plan: unwrap(await workspace.plans.cancel(state.plan)) })
      await refresh()
      if (resources || state.product) release()
      workspace = undefined
    },
    async remember(name: string, category: Category) {
      const panel = state.web
      ensure(panel?.task.live() && panel, 'cancelled')
      await client?.clear()
      update({ shown: false })
      const guard = () => rememberGuard(panel, name, category, verify)
      await guard()
      unwrap(await webSettings.remember(name, category.name, panel.task.user, guard))
    },
    adopt(choices: readonly import('../contracts').ClassificationDecision[]) {
      const panel = state.web
      ensure(panel?.task.live() && panel, 'cancelled')
      const accepted = new Map<string, Category>()
      for (const row of state.adopted ?? [])
        for (const id of row.itemIds) accepted.set(id, row.category)
      for (const d of choices) {
        const category = panel.categories.find(c => c.id === d.categoryId)
        if (category && (d.action === 'accept' || d.action === 'override'))
          accepted.set(d.objectId, category)
        else accepted.delete(d.objectId)
      }
      update({
        adopted: panel.categories
          .map(category => ({
            category,
            itemIds: [...accepted].filter(([, c]) => c.id === category.id).map(([id]) => id),
          }))
          .filter(row => row.itemIds.length),
      })
    },
    async applyClassification(categoryId: string) {
      const panel = state.web,
        row = state.adopted?.find(c => c.category.id === categoryId)
      ensure(
        panel &&
          row &&
          workspace &&
          panel.task.live() &&
          !state.lookupOnly &&
          !state.review &&
          !state.active,
        'cancelled'
      )
      await client?.clear()
      ensure(await verify(), 'conflict')
      const command = classificationCommand(workspace.group()?.preview.mode === 'paged', row)
      unwrap(
        await workspace.registry.execute(
          { ...command, version: 1 },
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
        const rows = await read()
        if (!(await confirmUnchanged(message, rows, read, current)) || !current()) return false
        unwrap(await history.clear(id, true))
        if (id === session) release()
        for (const { plan } of rows)
          if (resourceAction(plan)) {
            const services = resourceServices(scopeAuthority(() => undefined, 0))
            for (const d of plan.diffs) {
              services.categories.clear(d.id, plan.context)
              await services.entries.forget(`entry-undo:${d.id}`)
            }
          }
        return true
      } finally {
        update({ busy: false })
      }
    },
  }
}
export type Conversation = ReturnType<typeof createConversation>
