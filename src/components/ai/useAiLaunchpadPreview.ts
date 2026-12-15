import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { translate } from '@/lib/i18n'
import type { AiGroup } from '@/lib/aiOrganize'
import type { AiWebsiteAddition } from '@/lib/aiOrganizeSessions'
import { useToast } from '../ui/toast'
import type { AiOrganizePhase } from './aiOrganizePanelModel'

interface Draft {
  version?: string
  groups: AiGroup[]
  websites: AiWebsiteAddition[]
}

export function useAiLaunchpadPreview(
  phase: AiOrganizePhase,
  snapshotId: string | null,
  draft: Draft,
  onApply: (pending: Promise<void>) => Promise<void>,
  onDismiss: () => void
) {
  const toast = useToast()
  const pending = useRef(Promise.resolve())
  const previous = useRef<string | null>(null)
  const sent = useRef(false)
  const active = useRef<string | null>(null)
  const [request, setRequest] = useState(0)

  useEffect(() => {
    if (phase === 'applying') return
    active.current = null
    if (phase !== 'preview' || !snapshotId || !(draft.groups.length || draft.websites.length)) {
      if (!sent.current) return
      sent.current = false
      if (phase === 'idle') previous.current = null
      pending.current = pending.current
        .then(() => invoke<void>('ai_layout_request', { action: 'clearPreview', input: {} }))
        .catch(error => console.error('Failed to clear AI preview:', error))
      return
    }
    const key = `${snapshotId}:${request}`
    const reveal = previous.current !== key
    let cancelled = false
    const show = async () => {
      if (cancelled) return
      try {
        sent.current = true
        const result = await invoke<{ id: string }>('ai_layout_request', {
          action: 'showPreview',
          input: { ...draft, previewKey: key },
        })
        if (cancelled) return
        active.current = result.id
        previous.current = key
        if (reveal) await invoke('activate_main_window')
      } catch (error) {
        if (cancelled) return
        toast.error(translate('无法预览布局：{error}', { error: String(error) }))
      }
    }
    const schedule = () => {
      pending.current = pending.current.then(show)
    }
    const timer = window.setTimeout(schedule, reveal ? 0 : 160)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [draft, phase, request, snapshotId, toast])

  const apply = () => {
    if (phase !== 'preview') return
    active.current = null
    void onApply(pending.current)
  }
  const applyFromLaunchpad = useEffectEvent((id: string) => {
    if (id && id === active.current) apply()
  })
  const dismissFromLaunchpad = useEffectEvent((key: string) => {
    if (phase !== 'preview' || key !== `${snapshotId}:${request}`) return
    active.current = null
    previous.current = null
    onDismiss()
  })
  useEffect(() => {
    const chat = getCurrentWindow()
    const listeners = [
      chat.listen<string>('desktopgo:apply-preview', event => applyFromLaunchpad(event.payload)),
      chat.listen<string>('desktopgo:dismiss-preview', event =>
        dismissFromLaunchpad(event.payload)
      ),
    ]
    return () => {
      for (const listener of listeners) void listener.then(dispose => dispose())
    }
  }, [])
  return { apply, reveal: () => setRequest(current => current + 1) }
}
