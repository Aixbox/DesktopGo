import { useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { applyPanelAppearance, getSavedPanelAppearance } from '@/lib/appearance'
import { translate, useI18n } from '@/lib/i18n'
import { applyTheme, getSavedTheme, watchSystemTheme } from '@/lib/theme'
import {
  MAIN_WINDOW_APPEARANCE_SYNC_EVENT,
  type MainWindowAppearanceSyncPayload,
} from '@/lib/windowPersistent'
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
    if (!run?.needsIcons) return
    let disposed = false
    void hydrateSettings()
      .then(() => fetchIcons('ifChanged'))
      .then(() => {
        if (!disposed) setError('')
      })
      .catch(error => {
        if (!disposed) setError(String(error))
      })
    return () => {
      disposed = true
    }
  }, [run?.needsIcons, hydrateSettings, fetchIcons])

  useEffect(() => {
    const chat = getCurrentWindow()
    let disposed = false
    let shown = false
    let appearanceRequest = 0
    const stopWatchingTheme = watchSystemTheme()
    const syncAppearance = async () => {
      const request = ++appearanceRequest
      const [mode, appearance] = await Promise.allSettled([
        getSavedTheme(),
        getSavedPanelAppearance(),
      ])
      if (disposed || request !== appearanceRequest) return
      if (mode.status === 'fulfilled') applyTheme(mode.value)
      else console.error('Failed to sync AI window theme:', mode.reason)
      if (appearance.status === 'fulfilled') applyPanelAppearance(appearance.value)
      else console.error('Failed to sync AI window appearance:', appearance.reason)
      if (shown) return
      shown = true
      setReady(true)
      try {
        await chat.show()
        if (!disposed) await invoke('activate_window', { label: chat.label })
      } catch (error) {
        console.error('Failed to show AI window:', error)
      }
    }

    const sync = () => {
      void syncAppearance()
    }
    const unlistenAppearance = chat.listen<MainWindowAppearanceSyncPayload>(
      MAIN_WINDOW_APPEARANCE_SYNC_EVENT,
      ({ payload }) => {
        if (payload?.iconCornerRadius !== undefined || payload?.iconOpacity !== undefined) return
        void syncAppearance()
      }
    )
    const unlistenFocus = chat.onFocusChanged(({ payload }) => {
      if (payload) sync()
    })
    sync()
    return () => {
      disposed = true
      stopWatchingTheme()
      void unlistenAppearance.then(dispose => dispose())
      void unlistenFocus.then(dispose => dispose())
    }
  }, [])

  return (
    <main
      data-window-expanded={frame.isMaximized}
      className="settings-shell flex h-full min-h-0 flex-col overflow-hidden text-foreground scheme-light dark:scheme-dark"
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
