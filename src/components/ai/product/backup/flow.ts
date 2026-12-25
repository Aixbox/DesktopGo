import { obj } from '@earendil-works/pi-schema'
import {
  createCapabilityRegistry,
  refuse,
  success,
  type Authority,
  type CapabilityRegistry,
  type ConfirmationScope,
  type ExecutionRequest,
  type PlanRef,
  type Result,
  type ChangePlan,
} from '../../contracts/index'
import type { PlanCoordinator } from '../../plans/index'
import { nativeBackupPort, type BackupPort, type VerifiedScope } from './native'

export const backupEntries = {
  create: { key: 'backup', id: 'backup-create' },
  preview: { key: 'backup', id: 'backup-restore' },
  layout: { key: 'layoutLibrary', id: 'saved-layouts' },
} as const
export type BackupEntry = (typeof backupEntries)[keyof typeof backupEntries]
export type BackupAction = 'create' | 'preview'
export const backupTarget = 'backup:profile'
export const backupOperations = {
  status: 'backup.status',
  create: 'backup.create',
  preview: 'backup.verify',
} as const
const common = {
  version: 1,
  parameters: obj({}),
  objectTypes: ['profile'],
  dependencies: [],
  previewable: false,
  recoverable: false,
  resolve: () => success([backupTarget]),
}

/** Trusted settings host only. Never register these L3 actions in the public tool registry. */
export function createBackupFlow(
  authority: Authority,
  port: BackupPort = nativeBackupPort(),
  timeoutMs = 300000
) {
  const local = createCapabilityRegistry(authority)
  let pending = false
  let lastVerified: { action: BackupAction; scope: VerifiedScope; at: number } | null = null

  async function status() {
    const settings = port.inSettings()
    const snapshots = async (mode: 'paged' | 'scroll') => {
      try {
        const rows = await port.layouts(mode)
        return {
          auto: rows.filter(r => r.kind === 'auto').length,
          saved: rows.filter(r => r.kind === 'saved').length,
        }
      } catch {
        return null
      }
    }
    const [paged, scroll, restore] = await Promise.all([
      snapshots('paged'),
      snapshots('scroll'),
      settings ? port.restoreStatus().catch(() => 'unknown' as const) : ('unknown' as const),
    ])
    return {
      paged,
      scroll,
      restore,
      lastVerified: structuredClone(lastVerified),
      // User-chosen files aren't indexed. A past verification is not evidence of current existence.
      archivePresent: 'unknown' as const,
      recovery: {
        snapshot: 'layout-only',
        fullZip: [
          'settings',
          'both-layouts',
          'history',
          'icon-library',
          'wallpaper',
          'search-history',
          'ai-data',
          'knowledge',
          'managed-files',
        ],
        externalFiles: 'references-only',
        overwriteAndRestart: 'personal-confirmation-in-settings',
      } as const,
      unavailableReason: !settings
        ? ('settings-required' as const)
        : pending
          ? ('busy' as const)
          : null,
      entries: structuredClone(backupEntries),
    }
  }
  function register(registry: CapabilityRegistry) {
    return registry.register({
      ...common,
      id: backupOperations.status,
      risk: 'L0',
      description: '查询布局快照与完整 ZIP 校验状态 / Check snapshots and full ZIP verification',
      aliases: ['备份', '恢复范围', '布局历史', 'backup', 'restore', 'snapshot'],
      async execute(_, request) {
        const value = await status()
        const grant = await registry.validate(
          { id: backupOperations.status, version: 1, args: {} },
          request
        )
        if (!grant.ok) return refuse(grant.reason)
        return request.signal.aborted ? refuse('cancelled') : success(value)
      },
    })
  }

  for (const action of ['create', 'preview'] as const) {
    local.register({
      ...common,
      id: backupOperations[action],
      risk: 'L3',
      aliases: [],
      description:
        action === 'create'
          ? '创建并校验完整 ZIP / Create and verify ZIP'
          : '仅校验 ZIP / Verify ZIP only',
      async execute() {
        pending = true
        try {
          const verified = await port.verify(action)
          return verified ? success(verified) : refuse('cancelled')
        } catch (e) {
          if (e === 'busy' || e === 'flush' || e === 'changed') return refuse('conflict')
          if (e === 'corrupt' || e === 'invalid' || e === 'profile') return refuse('invalid')
          return refuse('failed')
        } finally {
          pending = false
        }
      },
    })
  }

  async function verify(
    action: BackupAction,
    input: ExecutionRequest
  ): Promise<Result<VerifiedScope>> {
    if (action !== 'create' && action !== 'preview') return refuse('invalid')
    if (!port.inSettings()) return refuse('unavailable')
    if (pending) return refuse('conflict')
    if (input.confirmation && input.confirmation.diffIds.length !== 1) return refuse('conflict')
    const { signal } = input
    if (signal.aborted) return refuse('cancelled')
    const request = {
      ...structuredClone({
        context: input.context,
        confirmation: input.confirmation,
        callId: input.callId,
      }),
      signal,
    }
    const call = { id: backupOperations[action], version: 1, args: {} }
    let cancel!: () => void
    let timer!: ReturnType<typeof setTimeout>
    const stop = new Promise<Result<never>>(resolve => {
      cancel = () => resolve(refuse('cancelled'))
      signal.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(() => resolve(refuse('timeout')), timeoutMs)
    })
    const deadline = performance.now() + timeoutMs
    try {
      const result = await Promise.race([local.execute(call, request), stop])
      if (!result.ok) return refuse(result.reason)
      const current = await local.validate(call, request)
      if (!current.ok) return refuse(current.reason)
      if (signal.aborted) return refuse('cancelled')
      if (!(performance.now() < deadline)) return refuse('timeout')
      const scope = result.value as VerifiedScope
      lastVerified = { action, scope: structuredClone(scope), at: Date.now() }
      return success(scope)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
  }

  /** Route BOTH plan apply buttons here when the trusted task requires a backup. No cached
   * status, user-picked old ZIP, layout snapshot or model flag can release this barrier.
   * The host issues a separate backup.create approval bound to the same plan revision. */
  async function confirmAfterBackup(
    plans: Pick<PlanCoordinator, 'get' | 'confirm'>,
    ref: PlanRef,
    request: ExecutionRequest,
    approvals: readonly ConfirmationScope[],
    backupApproval: ConfirmationScope
  ): Promise<Result<ChangePlan>> {
    const { signal } = request
    const pinned = structuredClone({
      ref,
      approvals,
      backupApproval,
      context: request.context,
      callId: request.callId,
    })
    const gate = pinned.backupApproval
    if (!gate || gate.planId !== pinned.ref.planId || gate.revision !== pinned.ref.revision)
      return refuse('conflict')
    const row = await plans.get(pinned.ref)
    if (!row.ok) return refuse(row.reason)
    const { context, state } = row.value
    const identity = [
      'callerId',
      'taskId',
      'sessionId',
      'source',
      'baseline',
      'authorizationVersion',
      'mode',
      'layoutMode',
    ] as const
    if (identity.some(key => context[key] !== pinned.context[key])) return refuse('conflict')
    if (state === 'applied') return row
    if (state !== 'preview') return refuse('conflict')
    const trusted = { context: pinned.context, callId: pinned.callId, signal, confirmation: null }
    const checked = await verify('create', { ...trusted, confirmation: gate })
    if (!checked.ok) return refuse(checked.reason)
    if (signal.aborted) return refuse('cancelled')
    // W02 checks live versions, authority, per-diff approvals and journal CAS again.
    return plans.confirm(pinned.ref, trusted, pinned.approvals, 'submit')
  }
  return { register, status, verify, confirmAfterBackup }
}
export type BackupStatus = Awaited<ReturnType<ReturnType<typeof createBackupFlow>['status']>>
