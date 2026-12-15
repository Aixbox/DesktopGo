import { useEffect, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { subscribeToAppLaunch } from '@/stores/iconStore'

const MIN_VISIBLE_MS = 1_200
const MAX_VISIBLE_MS = 10_000

export function AppLaunchStatus() {
  const [name, setName] = useState<string | null>(null)

  useEffect(() => {
    let activeRequest: Promise<void> | undefined
    let timer: number | undefined

    const unsubscribe = subscribeToAppLaunch((appName, request) => {
      window.clearTimeout(timer)
      activeRequest = request
      const startedAt = performance.now()
      setName(appName)

      const dismiss = () => {
        if (activeRequest !== request) return
        activeRequest = undefined
        window.clearTimeout(timer)
        setName(null)
      }

      timer = window.setTimeout(dismiss, MAX_VISIBLE_MS)
      request.then(() => {
        if (activeRequest !== request) return
        const remaining = MIN_VISIBLE_MS - (performance.now() - startedAt)
        if (remaining <= 0) return dismiss()
        window.clearTimeout(timer)
        timer = window.setTimeout(dismiss, remaining)
      }, dismiss)
    })

    return () => {
      unsubscribe()
      activeRequest = undefined
      window.clearTimeout(timer)
    }
  }, [])

  return (
    <div
      role="status"
      aria-atomic="true"
      className="pointer-events-none absolute inset-x-4 top-[74px] z-50 flex justify-center"
    >
      {name ? (
        <div className="launchpad-glass-panel-strong flex max-w-full items-center gap-2 rounded-full px-3 py-1.5 text-xs font-medium text-foreground">
          <LoaderCircle aria-hidden="true" className="size-3.5 shrink-0 motion-safe:animate-spin" />
          <span className="truncate">{translate('正在打开 {name}…', { name })}</span>
        </div>
      ) : null}
    </div>
  )
}
