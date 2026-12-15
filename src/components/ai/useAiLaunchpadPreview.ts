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
  onSync?: (layout: PersistedLayout) => void
  onRestore?: (id: string, layout: PersistedLayout) => void
  version?: string
  groups: AiGroup[]
  websites: AiWebsiteAddition[]
}

interface PreviewSession {
  snapshotId: string
  key: string
  id?: string
  draft?: Draft
  applying?: boolean
  previous?: PreviewSession
  received?: PersistedLayout
  revision?: number
}

interface PreviewStatus {
  id: string | null
  revision?: number
  layout?: PersistedLayout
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
  session.draft.onSync(status.layout)
}

function usePreviewEvents(
  activeRef: RefObject<PreviewSession | null>,
  apply: () => void,
  onDismiss: () => void
) {
  const dismiss = useEffectEvent((key: string) => {
    const current = activeRef.current
    if (!current || current.applying || (current.key !== key && current.previous?.key !== key))
      return
    activeRef.current = null
    onDismiss()
  })
  const accept = useEffectEvent((id: string) => {
    if (id && activeRef.current?.id === id) apply()
  })
  useEffect(() => {
    const chat = getCurrentWindow()
    const listeners = [
      chat.listen<string>('desktopgo:apply-preview', event => accept(event.payload)),
      chat.listen<string>('desktopgo:dismiss-preview', event => dismiss(event.payload)),
      chat.listen<PreviewStatus>('desktopgo:preview-edited', event =>
        receiveEdit(activeRef.current, event.payload)
      ),
      // A background webview can miss the exit event. Reconcile against the launchpad
      // only when returning to an already displayed preview, never during a refresh.
      chat.onFocusChanged(async ({ payload: focused }) => {
        const session = activeRef.current
        if (!focused || !session?.id || session.applying) return
        const id = session.id
        try {
          const status = await invoke<PreviewStatus>('ai_layout_request', {
            action: 'previewStatus',
            input: {},
          })
          if (activeRef.current !== session || session.id !== id || session.applying) return
          if (status.id !== id) dismiss(session.key)
          else receiveEdit(session, status)
        } catch (error) {
          console.error('Failed to check AI preview:', error)
        }
      }),
    ]
    return () => {
      for (const listener of listeners) void listener.then(dispose => dispose())
    }
  }, [activeRef])
}

export function useAiLaunchpadPreview(
  phase: AiOrganizePhase,
  snapshotId: string | null,
  draft: Draft,
  onApply: (pending: Promise<string>) => Promise<void>,
  onDismiss: () => void
) {
  const toast = useToast()
  const pending = useRef(Promise.resolve())
  const activeRef = useRef<PreviewSession | null>(null)
  const flush = useRef<(() => void) | null>(null)
  const [request, setRequest] = useState(0)
  useEffect(() => {
    if (phase === 'applying') return
    if (phase === 'loading') {
      // Flush a just-edited card before the next tool asks for the visible draft.
      if (activeRef.current && !activeRef.current.id) flush.current?.()
      return
    }
    const previous = activeRef.current
    if (
      phase !== 'preview' ||
      !snapshotId ||
      !(draft.layout || draft.groups.length || draft.websites.length)
    ) {
      activeRef.current = null
      if (previous)
        pending.current = pending.current
          .then(() =>
            invoke<void>('ai_layout_request', {
              action: 'clearPreview',
              input: { previewKey: previous.key },
            })
          )
          .catch(error => console.error('Failed to clear AI preview:', error))
      return
    }
    const session: PreviewSession =
      previous?.snapshotId === snapshotId
        ? previous
        : {
            snapshotId,
            key: crypto.randomUUID(),
            previous: previous?.id ? previous : undefined,
          }
    activeRef.current = session
    session.applying = false
    if (session.id && session.received && session.received === draft.layout) {
      session.draft = draft
      session.received = undefined
      return
    }
    if (session.id && session.draft === draft) return
    session.id = undefined
    const show = async () => {
      if (activeRef.current !== session) return
      try {
        const { id } = await invoke<{ id: string }>('ai_layout_request', {
          action: 'showPreview',
          input: {
            version: draft.version,
            groups: draft.groups,
            websites: draft.websites,
            layout: draft.layout,
            sourcePreview: draft.sourcePreview,
            snapshotId,
            previewKey: session.key,
          },
        })
        if (activeRef.current !== session || flush.current !== schedule) return
        session.id = id
        session.revision = undefined
        session.previous = undefined
        session.draft = draft
        if (previous !== session && !session.applying) await invoke('activate_main_window')
      } catch (error) {
        if (activeRef.current !== session || session.applying || flush.current !== schedule) return
        if (session.previous && draft.onRestore) {
          const status = await invoke<{ id: string; layout?: PersistedLayout }>(
            'ai_layout_request',
            { action: 'previewStatus', input: {} }
          ).catch(() => null)
          if (activeRef.current !== session) return
          if (status?.layout && status.id === session.previous.id) {
            activeRef.current = session.previous
            session.previous.received = status.layout
            draft.onRestore(session.previous.snapshotId, status.layout)
          }
        }
        toast.error(translate('无法预览布局：{error}', { error: String(error) }))
      }
    }
    let scheduled = false
    const schedule = () => {
      if (scheduled) return
      scheduled = true
      pending.current = pending.current.then(show)
    }
    flush.current = schedule
    const timer = window.setTimeout(schedule, previous === session ? 160 : 0)
    return () => window.clearTimeout(timer)
  }, [draft, phase, request, snapshotId, toast])

  const apply = () => {
    const session = activeRef.current
    if (phase !== 'preview' || !session || session.applying) return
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
  usePreviewEvents(activeRef, apply, onDismiss)
  const reveal = () => {
    if (activeRef.current?.id)
      void invoke('activate_main_window').catch(error => toast.error(String(error)))
    else setRequest(current => current + 1)
  }
  return { apply, reveal }
}
