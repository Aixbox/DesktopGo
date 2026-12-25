import { useEffect, useState } from 'react'
import { loadAiOrganizeSessions, type AiOrganizeSession } from '../../lib/aiOrganizeSessions'
import { usageAccess } from '../settings/aiUsage/ready'

type Failure = 'usage' | 'history'
const closed = () => false
const pending = { canWrite: closed, failure: null }
type State = { canWrite: () => boolean; failure: Failure | null }

/** A successful readiness ticket is tied to one open panel and one load attempt.
 * Callbacks retained by a queue, dialog or IPC listener must not outlive it. */
export function useAiSessionStartup(
  open: boolean,
  receive: (sessions: AiOrganizeSession[]) => void
) {
  const [state, setState] = useState<State>(pending)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!open) return
    let active = true
    async function initialize() {
      let failure: Failure = 'usage'
      try {
        if ((await usageAccess.ready()) !== true) {
          if (active) setState({ canWrite: closed, failure })
          return
        }
        if (!active) return
        failure = 'history'
        const sessions = await loadAiOrganizeSessions()
        if (!active) return
        receive(sessions)
        setState({ canWrite: () => active, failure: null })
      } catch {
        // IPC exceptions can include paths or payload text. Surface the exact
        // failing stage, never turn a rejected load into an empty conversation.
        if (active) setState({ canWrite: closed, failure })
      }
    }
    void initialize()
    return () => {
      active = false
      setState(pending)
    }
  }, [open, receive, attempt])
  return {
    canWrite: open ? state.canWrite : closed,
    sessionsLoaded: open && state.canWrite !== closed,
    failure: open ? state.failure : null,
    retry() {
      if (!open || !state.failure) return
      setState(pending)
      setAttempt(value => value + 1)
    },
  }
}

export function startupMessage(stage: Failure, english: boolean) {
  if (stage === 'usage')
    return english
      ? 'Usage history could not be imported. Your chats have not been changed.'
      : '用量历史导入失败，未更改原有会话。'
  return english
    ? 'Chat history could not be loaded. Your chats have not been changed.'
    : '会话历史载入失败，未更改原有会话。'
}
