import type { ReactNode } from 'react'
import type { CapabilityRegistry, OperationContext, Scope } from '../contracts'
import type { Choice } from './scope'

/** Local composition point only. No global command or window API is exported. */
export interface AssistantModule {
  id: string
  title: { zh: string; en: string }
  prompt: { zh: string; en: string }
  /** Return only grants derived from a trusted, explicit entry, never prompt text. */
  scope(choice: Choice): Pick<Scope, 'operations' | 'allowedIds' | 'protectedIds'> | null
  register(
    registry: CapabilityRegistry,
    context: OperationContext,
    signal: AbortSignal,
    render: (node: ReactNode) => void
  ): () => void
}
export const assistantModules = new Set<AssistantModule>()
export function registerAssistantModule(module: AssistantModule) {
  assistantModules.add(module)
  return () => {
    assistantModules.delete(module)
  }
}
