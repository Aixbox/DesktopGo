import { useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { translate, useI18n } from '@/lib/i18n'
import { useIconStore } from '@/stores/iconStore'
import { Button } from '../ui/button'
import { WindowTitlebar } from '../ui/WindowTitlebar'
import { useWindowFrame } from '../ui/useWindowFrame'
import {
  AiOrganizePanel,
  type AiOrganizePanelHandle,
  type AiOrganizePanelRunState,
} from './AiOrganizePanel'

export default function AiOrganizeWindow() {
  useI18n()
  const frame = useWindowFrame()
  const panel = useRef<AiOrganizePanelHandle>(null)
  const [run, setRun] = useState<AiOrganizePanelRunState>()
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const { hydrateSettings, fetchIcons, icons, customNames } = useIconStore()
  useEffect(() => {
    const chat = getCurrentWindow()
    let disposed = false
    void chat
      .show()
      .then(() => {
        if (!disposed) return invoke('activate_window', { label: chat.label })
      })
      .catch(error => console.error('Failed to show AI window:', error))
    return () => {
      disposed = true
    }
  }, [])

  useEffect(() => {
    const sync = async () => {
      await hydrateSettings()
      await fetchIcons('ifChanged')
      setReady(true)
      setError('')
    }
    void sync().catch(error => setError(String(error)))
    const unlisten = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) void sync().catch(error => setError(String(error)))
    })
    return () => {
      void unlisten.then(dispose => dispose())
    }
  }, [fetchIcons, hydrateSettings])

  return (
    <main
      data-window-expanded={frame.isMaximized}
      className="settings-shell flex h-full min-h-0 flex-col overflow-hidden text-foreground"
    >
      <div className="min-h-0 flex-1">
        {ready ? (
          <AiOrganizePanel
            ref={panel}
            frame={frame}
            icons={icons}
            customNames={customNames}
            onRunStateChange={setRun}
            onApplied={() => void fetchIcons('ifChanged')}
          />
        ) : (
          <WindowTitlebar frame={frame}>
            <span className="min-w-0 flex-1 truncate text-sm">{translate('AI 智能整理')}</span>
          </WindowTitlebar>
        )}
      </div>
      {error && (
        <p role="alert" className="p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {run?.hasPreview || run?.applying ? (
        <div className="flex items-center gap-2 border-t border-border bg-card px-4 py-3">
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">
            {translate('应用后才会保存布局。')}
          </span>
          <Button
            variant="outline"
            disabled={!run.canApply}
            onClick={() => panel.current?.showPreview()}
          >
            {translate('在启动台预览')}
          </Button>
          <Button disabled={!run.canApply} onClick={() => panel.current?.applyPreview()}>
            {translate(run.applying ? '应用中' : '应用布局')}
          </Button>
        </div>
      ) : null}
    </main>
  )
}
