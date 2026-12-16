import { useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { History } from 'lucide-react'
import { applyPanelAppearance, getSavedPanelAppearance } from '@/lib/appearance'
import { translate, useI18n } from '@/lib/i18n'
import { applyTheme, getSavedTheme, watchSystemTheme } from '@/lib/theme'
import {
  MAIN_WINDOW_APPEARANCE_SYNC_EVENT,
  type MainWindowAppearanceSyncPayload,
} from '@/lib/windowPersistent'
import { useIconStore } from '@/stores/iconStore'
import { Button } from '../ui/button'
import { Select } from '../ui/select'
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
  const needsIcons = Boolean(run?.snapshots.length)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const { hydrateSettings, fetchIcons, icons, customNames } = useIconStore()

  useEffect(() => {
    if (!needsIcons) return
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
  }, [needsIcons, hydrateSettings, fetchIcons])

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
      {run?.showPlanControls ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border bg-card px-4 py-3 max-[520px]:px-2 max-[520px]:[&>button]:px-2 max-[520px]:[&>button]:text-xs">
          <Select
            aria-label={translate('选择布局版本')}
            value={run.selectedId}
            disabled={run.selecting || run.applying}
            onValueChange={id => panel.current?.showPreview(id)}
            className="mr-auto h-9 w-auto min-w-32 max-w-full gap-2 rounded-button bg-card px-2.5 hover:bg-accent [&_[data-plan-prompt]]:hidden"
            contentClassName="bg-popover shadow-md"
            optionClassName="px-2.5 py-2"
            options={run.snapshots
              .map((plan, index) => ({
                value: plan.id,
                label: (
                  <span className="block" title={plan.prompt}>
                    <span className="flex items-center gap-1.5 text-[13px] font-medium tabular-nums">
                      <History aria-hidden="true" className="accent-foreground size-3.5 shrink-0" />
                      {translate('第 {index} 版', { index: plan.planNumber ?? index + 1 })}
                      {index === run.snapshots.length - 1 && (
                        <span className="accent-foreground text-xs">{translate('最新')}</span>
                      )}
                    </span>
                    {plan.prompt && (
                      <span
                        data-plan-prompt
                        className="mt-0.5 block truncate text-xs text-muted-foreground"
                      >
                        {plan.prompt}
                      </span>
                    )}
                  </span>
                ),
              }))
              .reverse()}
          />
          <Button
            variant="outline"
            disabled={run.selecting || run.applying || run.syncing}
            onClick={() => panel.current?.showPreview(run.selectedId)}
          >
            {translate(run.syncing ? '同步预览中' : '在启动台预览')}
          </Button>
          <Button disabled={!run.canApply} onClick={() => panel.current?.applyPreview()}>
            {translate(run.applying ? '应用中' : '应用布局')}
          </Button>
        </div>
      ) : null}
    </main>
  )
}
