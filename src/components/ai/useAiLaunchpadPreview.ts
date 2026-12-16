import { useEffect, useEffectEvent, useRef, useState, type RefObject } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { translate } from '@/lib/i18n'
import type { AiGroup } from '@/lib/aiOrganize'
import type { AiWebsiteAddition } from '@/lib/aiOrganizeSessions'
import { useToast } from '../ui/toast'
import type { AiOrganizePhase } from './aiOrganizePanelModel'
import type { PersistedLayout } from '../icon-grid/model'

interface Draft {
  layout?: PersistedLayout
  sourcePreview?: { id: string; revision: number }
  planNumber?: number
  onSync?: (layout: PersistedLayout, snapshotId: string) => void
  onRestore?: (id: string, layout: PersistedLayout) => void
  version?: string
  groups: AiGroup[]
  websites: AiWebsiteAddition[]
}

interface PreviewSession {
  snapshotId: string
  key: string
  needsReveal: boolean
  wake?: () => void
  id?: string
  draft?: Draft
  applying?: boolean
  previous?: PreviewSession
  received?: PersistedLayout
  revision?: number
}

interface PreviewStatus {
  id: string | null
  closedKey?: string | null
  revision?: number
  layout?: PersistedLayout
}

const busyDelays = [100, 200, 400, 800, 1200, 1600]

async function requestPreview(session: PreviewSession, draft: Draft, isCurrent: () => boolean) {
  const input = {
    version: draft.version,
    groups: draft.groups,
    websites: draft.websites,
    layout: draft.layout,
    sourcePreview: draft.sourcePreview,
    snapshotId: session.snapshotId,
    planNumber: draft.planNumber,
    previewKey: session.key,
  }
  for (let attempt = 0; isCurrent(); attempt++) {
    const result = await invoke<{ id: string } | { busy: true }>('ai_layout_request', {
      action: 'showPreview',
      input,
    })
    if ('id' in result) return result.id
    if (!isCurrent()) return
    const delay = busyDelays[attempt]
    if (!delay) throw new Error(translate('启动台正忙，请稍后点击“在启动台预览”。'))
    await new Promise<void>(resolve => {
      const timer = window.setTimeout(resolve, delay)
      session.wake = () => {
        window.clearTimeout(timer)
        resolve()
      }
    })
    session.wake = undefined
  }
}

function receiveEdit(session: PreviewSession | null, status: PreviewStatus) {
  if (
    !session?.id ||
    session.id !== status.id ||
    !status.layout ||
    session.applying ||
    !session.draft?.onSync
  )
    return
  if (status.revision !== undefined && (session.revision ?? -1) >= status.revision) return
  session.revision = status.revision
  session.received = status.layout
  session.draft.onSync(status.layout, session.snapshotId)
}

function usePreviewEvents(
  activeRef: RefObject<PreviewSession | null>,
  apply: () => void,
  onDismiss: () => void,
  retry: () => void
) {
  const dismiss = (key: string) => {
    const current = activeRef.current
    if (!current || current.applying || current.key !== key) return
    activeRef.current = null
    current.wake?.()
    onDismiss()
  }
  const reconcile = async () => {
    const session = activeRef.current
    if (!session || session.applying) return
    const id = session.id
    if (!id) return
    try {
      const status = await invoke<PreviewStatus>('ai_layout_request', {
        action: 'previewStatus',
        input: {},
      })
      if (activeRef.current !== session || session.id !== id || session.applying) return
      if (status.id === id) receiveEdit(session, status)
      else if (status.closedKey === session.key) dismiss(session.key)
      else if (!status.id) {
        // A recreated launchpad has lost its in-memory preview. Restore it quietly.
        session.id = undefined
        retry()
      }
    } catch (error) {
      console.error('Failed to check AI preview:', error)
    }
  }
  const check = useEffectEvent(reconcile)
  const dismissed = useEffectEvent(dismiss)
  const accept = useEffectEvent((id: string) => {
    if (id && activeRef.current?.id === id) apply()
  })
  useEffect(() => {
    const chat = getCurrentWindow()
    const listeners = [
      chat.listen<string>('desktopgo:apply-preview', event => accept(event.payload)),
      chat.listen<string>('desktopgo:dismiss-preview', event => dismissed(event.payload)),
      chat.listen<PreviewStatus>('desktopgo:preview-edited', ({ payload }) => {
        const session = activeRef.current
        receiveEdit(session?.previous?.id === payload.id ? session.previous : session, payload)
      }),
      chat.listen('desktopgo:launchpad-ready', () => {
        activeRef.current?.wake?.()
        return check()
      }),
      chat.onFocusChanged(({ payload: focused }) => {
        if (focused) return check()
      }),
    ]
    return () => {
      for (const listener of listeners) void listener.then(dispose => dispose())
    }
  }, [activeRef])
  return reconcile
}

export function useAiLaunchpadPreview(
  phase: AiOrganizePhase,
  snapshotId: string | null,
  draft: Draft,
  onApply: (pending: Promise<string>) => Promise<void>,
  onDismiss: () => void,
  selecting = false
) {
  const toast = useToast()
  const pending = useRef(Promise.resolve())
  const activeRef = useRef<PreviewSession | null>(null)
  const displayedKey = useRef<string | null>(null)
  const flush = useRef<(() => void) | null>(null)
  const mounted = useRef(false)
  const [request, setRequest] = useState(0)
  const [confirmed, setConfirmed] = useState<{ snapshotId: string; draft: Draft } | null>(null)
  const clearFailedSelection = useEffectEvent(() => {
    if (phase === 'preview') onDismiss()
  })
  useEffect(() => {
    if (phase === 'applying') return
    if (phase === 'loading') {
      // Flush a just-edited card before the next tool asks for the visible draft.
      if (activeRef.current && !activeRef.current.id) flush.current?.()
      return
    }
    const previous = activeRef.current
    previous?.wake?.()
    if (
      phase !== 'preview' ||
      !snapshotId ||
      !(draft.layout || draft.groups.length || draft.websites.length)
    ) {
      activeRef.current = null
      if (previous)
        pending.current = pending.current
          .then(async () => {
            // A switch may still be waiting for the launchpad, with the old
            // plan on screen. Clear the last acknowledgement in this queue.
            if (!displayedKey.current) return
            await invoke<void>('ai_layout_request', {
              action: 'clearPreview',
              input: { previewKey: displayedKey.current },
            })
            displayedKey.current = null
            if (mounted.current) setConfirmed(null)
          })
          .catch(error => console.error('Failed to clear AI preview:', error))
      return
    }
    const session: PreviewSession =
      previous?.snapshotId === snapshotId
        ? previous
        : {
            snapshotId,
            key: crypto.randomUUID(),
            needsReveal: true,
            previous: previous?.id ? previous : previous?.previous,
          }
    activeRef.current = session
    session.applying = false
    if (session.id && session.received && session.received === draft.layout) {
      session.draft = draft
      session.received = undefined
      setConfirmed({ snapshotId, draft })
      return
    }
    if (session.id && session.draft === draft) return
    session.id = undefined
    const isCurrent = () =>
      mounted.current && activeRef.current === session && flush.current === schedule
    const show = async () => {
      try {
        const id = await requestPreview(session, draft, isCurrent)
        if (!id) return
        displayedKey.current = session.key
        if (!isCurrent()) return
        session.id = id
        session.revision = 0
        session.previous = undefined
        session.draft = draft
        setConfirmed({ snapshotId, draft })
        if (session.needsReveal && !session.applying)
          void invoke('activate_main_window').catch(error => toast.error(String(error)))
        session.needsReveal = false
      } catch (error) {
        if (!isCurrent() || session.applying) return
        if (session.previous && draft.onRestore) {
          const status = await invoke<{ id: string; layout?: PersistedLayout }>(
            'ai_layout_request',
            { action: 'previewStatus', input: {} }
          ).catch(() => null)
          if (!isCurrent()) return
          if (status?.layout && status.id === session.previous.id) {
            activeRef.current = session.previous
            session.previous.received = status.layout
            draft.onRestore(session.previous.snapshotId, status.layout)
          }
        }
        // Leave the failed version in the picker so a fresh selection can recheck it.
        if (activeRef.current === session) clearFailedSelection()
        toast.error(
          translate('无法预览布局：{error}', {
            error: error instanceof Error ? error.message : String(error),
          })
        )
      }
    }
    let scheduled = false
    const schedule = () => {
      if (scheduled) return
      scheduled = true
      pending.current = pending.current.then(show)
    }
    flush.current = schedule
    if (session.needsReveal || !session.draft) {
      schedule()
      return
    }
    const timer = window.setTimeout(schedule, 160)
    return () => window.clearTimeout(timer)
  }, [draft, phase, request, snapshotId, toast])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      activeRef.current?.wake?.()
    }
  }, [])

  const apply = () => {
    const session = activeRef.current
    if (
      selecting ||
      phase !== 'preview' ||
      !session ||
      session.snapshotId !== snapshotId ||
      session.applying
    )
      return
    session.applying = true
    flush.current?.()
    void onApply(
      pending.current.then(() => {
        if (!session.id || session.draft !== draft || activeRef.current !== session)
          throw new Error(translate('预览已取消。'))
        return session.id
      })
    )
  }
  const retry = () => {
    setConfirmed(null)
    setRequest(current => current + 1)
  }
  const reconcile = usePreviewEvents(
    activeRef,
    apply,
    () => {
      displayedKey.current = null
      setConfirmed(null)
      onDismiss()
    },
    retry
  )
  const reveal = () => {
    if (selecting || phase !== 'preview') return
    void invoke('activate_main_window').catch(error => toast.error(String(error)))
    if (activeRef.current?.id) void reconcile()
    else retry()
  }
  const previewReady = confirmed?.snapshotId === snapshotId && confirmed.draft === draft
  return { apply, reveal, previewReady }
}
