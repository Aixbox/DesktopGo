import type { PersistedLayout, PersistedPlacement } from '../../icon-grid/model'
import type { SettingValueMap } from '../../../lib/settingsStore'
import type { LaunchpadGridViewMode } from '../../../types'
import type {
  AI_CONTRACT_VERSION,
  ConfirmationScope,
  ExecutionRequest,
  OperationContext,
  PlanRef,
  Refusal,
  Result,
  Risk,
} from './capability'

export type SettingKey = Exclude<keyof SettingValueMap, 'onboardingPending'>
/** Directories never travel as paths. Wallpaper references are local opaque handles. */
export type PublicSettings = {
  [K in SettingKey]: K extends 'createFileTargetDir' | 'importedFilesDirectory'
    ? { configured: boolean }
    : K extends 'launchpadBackgroundImage'
      ? { resourceId: string | null }
      : SettingValueMap[K]
}
export interface DiffBase {
  id: string
  dependsOn: readonly string[]
  risk: Risk
  preview: 'live' | 'description' | 'none'
  recovery: 'undo' | 'compensate' | 'none'
}
export type SettingDiff = {
  [K in SettingKey]: DiffBase & {
    kind: 'setting'
    key: K
    saved: PublicSettings[K]
    effective: PublicSettings[K] | null
    target: PublicSettings[K]
  }
}[SettingKey]
export interface SettingsDraft {
  version: typeof AI_CONTRACT_VERSION
  baseline: string
  revision: number
  /** Missing = unchanged. null effective value in diffs = unknown. */
  target: Partial<PublicSettings>
  diffs: readonly SettingDiff[]
}
export interface ItemOutcome {
  diffId: string
  state: 'applied' | 'restored' | 'skipped' | 'failed' | 'manual' | 'restart-required'
  reason?: Refusal
  setting?: SettingKey
}
export interface SettingEffect extends ItemOutcome {
  actual: Partial<PublicSettings> | null
  /** Opaque, host-local. Absent if nothing to compensate. */
  compensationRef?: string
}
/** Internal W05 port, not a model tool. */
export interface SettingsExecutor {
  apply(diffs: readonly SettingDiff[], request: ExecutionRequest): Promise<Result<SettingEffect[]>>
  compensate(ref: string, request: ExecutionRequest): Promise<Result<SettingEffect>>
}
export interface GridMeasurement {
  geometryKey: string
  columns: number
  rows: number
  width: number
  height: number
}
export interface ManualEdit extends PlanRef {
  layoutRevision: number
  geometryKey: string
  placements: readonly PersistedPlacement[]
  /** Absent = group membership/order unchanged. */
  groups?: PersistedLayout['scrollGroups']
}
/** Local only: raw layouts may contain private IDs. null original = initialize target mode. */
export interface LayoutDraft extends PlanRef {
  mode: LaunchpadGridViewMode
  settings: SettingsDraft
  measurement: GridMeasurement
  original: PersistedLayout | null
  layoutRevision: number
  draft: PersistedLayout
  edits: readonly ManualEdit[]
}
/** Display summaries only. Host resolves execution data from immutable plan revision. */
export type PlanDiff =
  | SettingDiff
  | (DiffBase & {
      kind: 'action'
      capabilityId: string
      capabilityVersion: number
      targetIds: readonly string[]
      before: string
      after: string
    })
export interface ChangePlan extends PlanRef {
  version: typeof AI_CONTRACT_VERSION
  context: OperationContext
  diffs: readonly PlanDiff[]
  selectedDiffIds: readonly string[]
  /** Required groups, not evidence of approval. */
  confirmations: readonly ConfirmationScope[]
  state:
    | 'draft'
    | 'preview'
    | 'pending'
    | 'applying'
    | 'applied'
    | 'cancelled'
    | 'conflict'
    | 'partial'
    | 'failed'
    | 'undone'
  outcomes: readonly ItemOutcome[]
  undoRef: string | null
}
export interface PlanPort {
  get(ref: PlanRef): Promise<Result<ChangePlan>>
  edit(edit: ManualEdit): Promise<Result<ChangePlan>>
  /** Host owns idempotency by planId+revision; submit does not grant authority. */
  submit(ref: PlanRef, request: ExecutionRequest): Promise<Result<ChangePlan>>
  undo(ref: PlanRef, request: ExecutionRequest): Promise<Result<ChangePlan>>
}
