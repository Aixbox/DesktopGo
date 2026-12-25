import { useEffect, useState } from 'react'
import { listenSettingsEntry } from '../../settings/aiUsage/context'
import { listenLaunchpadEntry } from '../useOpenAiWindow'
import { listenResourceEntry } from './resourceEntry'
import { createConversation } from './controller'

export function useConversation(session: string | null, open: boolean) {
  const [chat] = useState(createConversation)
  useEffect(() => {
    chat.switchSession(session ?? '')
  }, [session, chat])
  useEffect(() => {
    if (!open) return
    let disposed = false
    const resources = listenResourceEntry(chat.entry)
    const stop = listenSettingsEntry(chat.entry)
    const launch = Promise.resolve()
      .then(() =>
        disposed
          ? undefined
          : listenLaunchpadEntry(entry => {
              if (!disposed) chat.entry(entry)
            })
      )
      .catch(chat.error)
    const close = () => chat.release()
    window.addEventListener('pagehide', close)
    return () => {
      disposed = true
      window.removeEventListener('pagehide', close)
      resources()
      stop()
      void launch.then(off => off?.())
      chat.release()
    }
  }, [open, chat])
  return chat
}
