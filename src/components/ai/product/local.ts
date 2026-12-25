import { obj, str, oneOf, int, opt } from '@earendil-works/pi-schema'
import {
  createCapabilityRegistry,
  refuse,
  success,
  type Authority,
  type CapabilityRegistry,
  type ConfirmationScope,
  type ExecutionRequest,
  type CapabilityCall,
} from '../contracts/index'
import { equal } from '../plans/layout'
import { ensure, unwrap } from '../plans/journal'
import {
  registerModelUpdateCapabilities,
  modelUpdateCapabilities as caps,
  type ModelUpdateChange,
  type ModelPage,
  type UpdateStatus,
} from './modelUpdate/service'
import { diagnoseDesktopGo, searchBundledHelp, helpCapabilities } from '../help/index'
import { checkPreferenceWrite } from '../preferences/index'
import { publicValue } from '../runtime/privacy'

export type HelpState = {
  diagnosis?: Awaited<ReturnType<typeof diagnoseDesktopGo>>
  results?: ReturnType<typeof searchBundledHelp>
  query?: string
}
export function registerHelp(
  registry: CapabilityRegistry,
  english: boolean,
  show: (state: HelpState) => void
) {
  const language = english ? 'en' : 'zh'
  const common = {
    version: 1,
    dependencies: [],
    objectTypes: ['help'],
    risk: 'L0' as const,
    previewable: false,
    recoverable: false,
    resolve: () => success(['help']),
  }
  const [search, diagnose] = helpCapabilities
  const a = registry.register({
    ...common,
    id: search.id,
    aliases: search.aliases,
    description: '检索本版本帮助 / Search bundled DesktopGo help',
    parameters: obj({
      query: str({ minLength: 1, maxLength: 160 }),
      page: opt(int({ minimum: 0, maximum: 999 })),
    }),
    async execute(args, r) {
      const results = searchBundledHelp({ ...args, language })
      if (r.signal.aborted) return refuse('cancelled')
      show({ results, query: args.query, diagnosis: undefined })
      return success({
        ...results,
        citations: results.citations
          .map(({ line, heading, excerpt, version, source }) => ({
            line,
            heading,
            excerpt,
            version,
            source,
          }))
          .filter(c => publicValue(c, [])),
      })
    },
  })
  const b = registry.register({
    ...common,
    id: diagnose.id,
    aliases: diagnose.aliases,
    description: '本机只读诊断，区分事实与推测 / Diagnose companion search, shortcuts and service',
    parameters: obj({ topic: oneOf(diagnose.parameters.topic.slice()) }),
    async execute({ topic }, r) {
      const diagnosis = await diagnoseDesktopGo({ topic, language })
      if (r.signal.aborted) return refuse('cancelled')
      show({ diagnosis, query: undefined, results: undefined })
      const { facts, unknown, hypotheses, suggestions, version } = diagnosis
      return success({ facts, unknown, hypotheses, suggestions, version })
    },
  })
  return () => {
    a()
    b()
  }
}
export type ModelState = {
  models?: ModelPage
  update?: UpdateStatus
  outcome?: 'failed' | 'restored' | 'manual' | 'applied' | 'restart-required' | 'conflict'
}
// The local registry also owns network and effectful operations. Only explicitly
// selected read adapters are bridged to Pi; it cannot send a check or a ticket.
export function modelDesk(
  registry: CapabilityRegistry,
  authority: Authority,
  request: () => ExecutionRequest,
  show: (s: ModelState & {notice?:string}) => void,
  english: boolean,
  requiresBackup:()=>boolean
) {
  let ticket: { id: string; args: unknown; callId: string; scope: ConfirmationScope } | undefined
  const personal: Authority = {
    ...authority,
    consume(check) {
      if (
        !ticket ||
        check.callId !== ticket.callId ||
        check.capability.id !== ticket.id ||
        !equal(check.args, ticket.args) ||
        !equal(ticket.scope, check.confirmation) ||
        !authority.current(check).ok
      )
        return refuse('denied')
      ticket = undefined
      return success(null)
    },
  }
  const local = createCapabilityRegistry(personal)
  const service = registerModelUpdateCapabilities(local, personal, undefined, async () => {
    const { context, signal } = request()
    unwrap(
      await checkPreferenceWrite(Number(context.baseline.split(':')[0]), [
        { id: 'desktopgo.model', topics: ['settings'] },
      ])
    )
    ensure(!signal.aborted, 'cancelled')
    ensure(!requiresBackup(),'confirmation-required')
  })
  const read = async (call: CapabilityCall, r: ExecutionRequest) => {
    const result = await local.execute(call, r)
    if (!result.ok) return result
    if (call.id === caps.models.id) show({ models: result.value as ModelPage })
    else show({ update: result.value as UpdateStatus, outcome: undefined })
    return result
  }
  const remove = [caps.version, caps.models].map(cap =>
    registry.register({
      ...cap,
      parameters:
        cap === caps.models ? obj({ offset: opt(int({ minimum: 0, maximum: 100000 })) }) : obj({}),
      resolve: () => success([...cap.objectTypes]),
      execute: (args, r) => read({ id: cap.id, version: 1, args }, r),
    })
  )
  return {
    dispose() {
      ticket = undefined
      remove.forEach(off => off())
      service.dispose()
    },
    cancel: service.cancel,
    async check() {
      unwrap(await read({ id: caps.check.id, version: 1, args: {} }, request()))
    },
    async confirm(call: { id: string; version: 1; args: ModelUpdateChange }) {
      if(requiresBackup()){show({notice:'backup-required'});return}
      const r = request(),
        kind = call.id === caps.install.id ? 'install' : 'switch'
      ensure(r.context.mode === 'collaborate' && call.id === caps[kind].id, 'denied')
      const diff = unwrap(service.preview(kind, call.args, r.context))
      ensure(diff.kind === 'action', 'invalid')
      const prompt =
        kind === 'install'
          ? english
            ? 'Install this release? Restart will be required.'
            : '安装此版本？安装后需要重启。'
          : english
            ? 'Switch the active model?'
            : '切换当前模型？'
      if (
        (await window.confirm(`${diff.risk} · ${prompt}\n${diff.before} → ${diff.after}`)) !== true
      ) {
        service.cancel(call.args.snapshot)
        return
      }
      ensure(
        !r.signal.aborted && equal(diff, unwrap(service.preview(kind, call.args, r.context))),
        'conflict'
      )
      const scope = {
        planId: call.args.snapshot,
        revision: 1,
        risk: diff.risk,
        targetIds: diff.targetIds,
        diffIds: [diff.id],
      }
      ticket = { id: call.id, args: structuredClone(call.args), scope, callId: r.callId }
      try {
        const result = await local.execute(call, { ...r, confirmation: scope })
        const state = !result.ok
          ? (result.partial as { state?: string } | undefined)?.state
          : undefined
        show({
          outcome: result.ok
            ? kind === 'install'
              ? 'restart-required'
              : 'applied'
            : state === 'manual' || state === 'restored'
              ? state
              : result.reason === 'conflict'
                ? 'conflict'
                : 'failed',
          ...(kind === 'switch' ? { models: undefined } : { update: undefined }),
        })
        if (result.ok && kind === 'switch')
          await read({ id: caps.models.id, version: 1, args: {} }, request())
      } finally {
        ticket = undefined
      }
    },
  }
}
