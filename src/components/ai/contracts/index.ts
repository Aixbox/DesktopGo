/** DesktopGo AI contract v1, baseline 646a905. Test doubles are deliberately not exported.
 * W01/CLI: createCapabilityRegistry(authority).register(capability); use validate/execute.
 * W02/W08: PlanPort.get({planId,revision}); emit AI_WINDOW_EVENT with WindowEvent.
 * W03/W10: LayoutDraft.original -> draft; send ManualEdit to PlanPort.edit.
 * W04/W05: SettingsDraft.diffs -> SettingsExecutor.apply(diffs, request).
 * W06/W08: SearchConsent -> ClassificationEvidence[] -> ClassificationDecision[].
 * W07/W09: UsagePort.record(event); load({sessionRef}); navigate via Navigation.
 * W11 owns host wiring, native commands and trusted authority. No native commands added here.
 */
export * from './capability'
export * from './plan'
export * from './exchange'
export type { PersistedLayout, ScrollGroupMeta } from '../../icon-grid/model'
export type { SettingValueMap } from '../../../lib/settingsStore'
export type { AgentUsage } from '../agentContext'
