import { useCallback, useEffect, useRef } from 'react'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { translate } from '@/lib/i18n'
import { useToast } from '../ui/toast'
import { mountAssistantConsumers } from './conversation/consumers'
import {
  activeContainer,
  captureEntry,
  type EntryTarget,
  type LaunchpadEntry,
} from './preview/entry'

export function useLaunchpadAssistant(
  mode: LaunchpadEntry['layoutMode'],
  selection: string[],
  close: () => void,
  preview: boolean
) {
  const livePreview = useRef(preview)
  useEffect(() => {
    livePreview.current = preview
  }, [preview])
  useEffect(() => mountAssistantConsumers(() => livePreview.current), [])
  const open = useOpenWithEntry()
  const enter = useCallback(
    (target?: EntryTarget) => {
      const entry = preview
        ? undefined
        : captureEntry(mode, activeContainer(mode), selection, target)
      close()
      void open(entry)
    },
    [open, close, preview, mode, selection]
  )
  useEffect(() => {
    const selected = (e: Event) => enter((e as CustomEvent<EntryTarget>).detail)
    window.addEventListener('desktopgo:ask-assistant', selected)
    return () => window.removeEventListener('desktopgo:ask-assistant', selected)
  }, [enter])
  return useCallback(() => enter(), [enter])
}

const entryEvent = 'desktopgo:assistant-entry'
const readyEvent = 'desktopgo:assistant-entry-ready'
const acceptedEvent = 'desktopgo:assistant-entry-accepted'

/** Install once in the chat window. New webviews can miss the initial emit. */
export async function listenLaunchpadEntry(receive: (entry: LaunchpadEntry) => void) {
  const chat = getCurrentWindow()
  const seen = new Set<string>()
  const stop = await chat.listen<LaunchpadEntry>(entryEvent, ({ payload }) => {
    if (!seen.has(payload.entryId)) {
      seen.add(payload.entryId)
      receive(payload)
    }
    return chat.emitTo('main', acceptedEvent, payload.entryId)
  })
  await chat.emitTo('main', readyEvent)
  return stop
}

export function useOpenAiWindow() {
  const open = useOpenWithEntry()
  return useCallback(() => open(), [open])
}

function useOpenWithEntry() {
  const toast = useToast()
  const opening = useRef(false)
  const pending = useRef<LaunchpadEntry | null>(null)
  const send = useCallback(async () => {
    if (pending.current) await getCurrentWindow().emitTo('ai', entryEvent, pending.current)
  }, [])
  useEffect(() => {
    const main = getCurrentWindow()
    const stops = [
      main.listen(readyEvent, send),
      main.listen<string>(acceptedEvent, ({ payload }) => {
        if (pending.current?.entryId === payload) pending.current = null
      }),
      main.listen('desktopgo:ai-closed', () => {
        pending.current = null
      }),
    ]
    return () => stops.forEach(stop => void stop.then(dispose => dispose()))
  }, [send])
  return useCallback(
    async (entry?: LaunchpadEntry) => {
      if (entry) pending.current = entry
      if (opening.current) return
      opening.current = true
      try {
        const existing = await WebviewWindow.getByLabel('ai')
        if (!existing) {
          await invoke('create_ai_window', { title: `DesktopGo · ${translate('AI 助手')}` })
        } else {
          await existing.unminimize()
          await existing.show()
          await invoke('activate_window', { label: 'ai' })
        }
        await send()
      } catch (error) {
        pending.current = null
        console.error('Failed to open AI window:', error)
        toast.error(translate('无法打开 AI 对话窗口，请重试。'))
      } finally {
        opening.current = false
      }
    },
    [toast, send]
  )
}
