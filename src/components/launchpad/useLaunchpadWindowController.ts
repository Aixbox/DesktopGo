import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { invoke } from '@tauri-apps/api/core'
import { WebviewWindow } from '@tauri-apps/api/webviewWindow'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { translate } from '@/lib/i18n'
import { loadOnboarding, readOnboardingState, type OnboardingState } from '@/lib/onboarding'
import { getSetting, onSettingChange, peekSetting } from '@/lib/settingsStore'
import { mountPolicies, openFocusPolicy } from '../ai/effects/policies'
import { subscribeSettings } from '../ai/effects/sync'
import { useDesktopTileMode } from '@/lib/useDesktopTileMode'
import { getDesktopTileEnabled } from '@/lib/desktopTile'
import { applyTheme, getSavedTheme } from '@/lib/theme'
import {
  LAUNCHPAD_SHOWN_EVENT,
  MAIN_WINDOW_APPEARANCE_SYNC_EVENT,
  SETTINGS_RETURNED_TO_MAIN_EVENT,
  WINDOW_PERSISTENT_SYNC_EVENT,
  type MainWindowAppearanceSyncPayload,
  type WindowPersistentSyncPayload,
} from '@/lib/windowPersistent'
import { applyWindowStyle, getSavedWindowStyle } from '@/lib/windowStyle'
import { applySavedAppearance } from '@/lib/appearance'
import {
  LAUNCHPAD_LAYOUT_RESET_EVENT,
  type LaunchpadLayoutResetPayload,
} from '@/components/icon-grid/services/layoutStore'
import { useToast } from '@/components/ui/toast'
import { buildIconSelectionKey, useIconStore } from '@/stores/iconStore'
import { findNewlyAddedIconKeys } from './iconRefreshPolicy'
import { useLaunchpadShortcutNotice } from './useLaunchpadShortcutNotice'
import { loadIconGrid, loadScrollableIconGrid } from './launchpadGridChunks'
import { waitForWindowGeometrySync } from '@/lib/windowGeometry'
import { clearIconColors } from '@/lib/iconColorSampling'
import { clearRoundedIcons } from '../icon-grid/services/roundedIcon'
import { focusLaunchpadSearchInput } from '@/lib/launchpadFocus'

const launchUrl = new URL(window.location.href)
const replacementMode = launchUrl.searchParams.get('replacementMode')
export const openImportOnReplacement =
  Boolean(replacementMode) && launchUrl.searchParams.get('quickImport') === '1'
const preservePosition = launchUrl.searchParams.get('replacementPlacement') === 'positioned'
if (replacementMode) {
  launchUrl.searchParams.delete('replacementMode')
  launchUrl.searchParams.delete('replacementPlacement')
  launchUrl.searchParams.delete('quickImport')
  window.history.replaceState(window.history.state, '', launchUrl)
}
const EXTERNAL_SHOW_CLICK_GUARD_MS = 350

async function waitForSettingsWindowDisposed() {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!(await WebviewWindow.getByLabel('settings'))) return
    await new Promise(resolve => window.setTimeout(resolve, 25))
  }
}

interface UseLaunchpadWindowControllerParams {
  fetchIcons: () => Promise<void>
  hydrateSettings: () => Promise<void>
  reloadSearchSettings: () => Promise<void>
  searchInputRef: MutableRefObject<HTMLInputElement | null>
  setLayoutResetToken: (update: (current: number) => number) => void
  openOnboarding: (setup: OnboardingState) => Promise<unknown>
  onNewIconsImported: (iconKeys: string[]) => void
}

export function useLaunchpadWindowController({
  fetchIcons,
  hydrateSettings,
  reloadSearchSettings,
  searchInputRef,
  setLayoutResetToken,
  openOnboarding,
  onNewIconsImported,
}: UseLaunchpadWindowControllerParams) {
  useLaunchpadShortcutNotice()
  const toast = useToast()
  const launchpadSurfaceRef = useRef<HTMLDivElement | null>(null)
  const bypassNextFocusGuardRef = useRef(false)
  const suppressBackgroundClickUntilRef = useRef(0)
  const [windowPersistentEnabled, setWindowPersistentEnabled] = useState(false)
  const { desktopTileEnabled, desktopTileBusy, setDesktopTileMode } = useDesktopTileMode()
  const [mainWindowAlwaysOnTopEnabled, setMainWindowAlwaysOnTopEnabled] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const [gridReady, setGridReady] = useState(false)
  const notifiedReady = useRef(false)
  const markGridReady = useCallback(() => setGridReady(true), [])
  const hasIcons = useIconStore(state => state.icons.length > 0)

  useEffect(() => {
    let disposed = false
    const stops: Array<() => void> = []
    const current = getCurrentWindow()
    const refresh = () => {
      if (!disposed && notifiedReady.current) void useIconStore.getState().fetchIcons('ifChanged')
    }
    for (const registration of [
      current.listen('desktopgo://trim-icon-cache', () => {
        clearIconColors()
        clearRoundedIcons()
      }),
      current.onScaleChanged(refresh),
      current.listen('desktopgo://launchpad-restored', refresh),
    ]) {
      void registration
        .then(stop => {
          if (disposed) stop()
          else stops.push(stop)
        })
        .catch(() => undefined)
    }
    return () => {
      disposed = true
      stops.forEach(stop => stop())
    }
  }, [])

  const syncMainWindowAlwaysOnTopState = useCallback(async () => {
    try {
      setMainWindowAlwaysOnTopEnabled(
        await invoke<boolean>('get_main_window_always_on_top_enabled')
      )
    } catch (error) {
      console.error('Failed to sync launchpad always-on-top state:', error)
    }
  }, [])

  const appearanceSyncedAt = useRef(0)
  const syncWindowAppearance = useCallback(async (onFocus = false) => {
    // Settings emits an explicit appearance event. Avoid repeatedly transferring
    // the wallpaper on focus, but keep a fallback for missed notifications.
    if (onFocus && Date.now() - appearanceSyncedAt.current < 60_000) return
    try {
      const [savedWindowStyle, persistentEnabled, savedTheme] = await Promise.all([
        getSavedWindowStyle(),
        getSetting('windowPersistent'),
        getSavedTheme(),
        applySavedAppearance(),
      ])
      setWindowPersistentEnabled(persistentEnabled)
      applyTheme(savedTheme)
      applyWindowStyle(savedWindowStyle, persistentEnabled)
      appearanceSyncedAt.current = Date.now()
    } catch (error) {
      appearanceSyncedAt.current = 0
      console.error('Failed to sync launchpad appearance:', error)
    }
  }, [])

  const syncExternalState = useCallback(async () => {
    try {
      const state = useIconStore.getState()
      state.clearSelection()
      await state.hydrateSettings()
      await state.fetchIcons('ifChanged')
      await Promise.all([
        syncMainWindowAlwaysOnTopState(),
        reloadSearchSettings(),
        syncWindowAppearance(true),
      ])
    } catch (error) {
      console.error('Failed to sync launchpad state:', error)
    }
  }, [reloadSearchSettings, syncMainWindowAlwaysOnTopState, syncWindowAppearance])

  useEffect(() => {
    let disposed = false
    void (async () => {
      try {
        if (replacementMode) {
          const attached = await getDesktopTileEnabled()
          if (disposed) return
          if (attached !== (replacementMode === 'tile')) {
            toast.error(
              attached
                ? translate('未能恢复普通窗口，已保留桌面磁贴。')
                : translate('桌面磁贴未能打开，已恢复普通窗口。'),
              {
                key: 'desktop-tile-mode',
              }
            )
          }
        }
        const [onboarding] = await Promise.all([
          loadOnboarding().catch(error => {
            console.error('Failed to load onboarding preferences:', error)
            return null
          }),
          hydrateSettings(),
        ])
        if (disposed) return
        const { windowMode, launchpadGridViewMode, applyWindowMode } = useIconStore.getState()
        const preloadGrid =
          launchpadGridViewMode === 'scroll' ? loadScrollableIconGrid : loadIconGrid
        await Promise.all([
          onboarding ? openOnboarding(onboarding) : preloadGrid(),
          applyWindowMode(windowMode, preservePosition),
        ])
        if (disposed) return
        // 引导页取代网格，重建窗口时无需等待网格挂载。
        if (onboarding) setGridReady(true)
        await fetchIcons()
        await syncMainWindowAlwaysOnTopState()
        await syncWindowAppearance()
      } catch (error) {
        console.error('Failed to initialize launchpad settings:', error)
      } finally {
        if (!disposed) setInitialized(true)
      }
    })()
    return () => {
      disposed = true
    }
  }, [
    fetchIcons,
    hydrateSettings,
    openOnboarding,
    syncMainWindowAlwaysOnTopState,
    syncWindowAppearance,
    toast,
  ])

  useEffect(() => {
    if (notifiedReady.current || !initialized || (replacementMode && hasIcons && !gridReady)) return
    let disposed = false
    void (async () => {
      if (replacementMode) await waitForWindowGeometrySync()
      if (disposed) return
      await invoke('notify_main_window_ready')
      notifiedReady.current = true
      // A replacement webview can accept draft restoration after settings and icons load.
      if (!disposed) await getCurrentWindow().emitTo('ai', 'desktopgo:launchpad-ready')
    })().catch(error => console.error('Failed to notify launchpad readiness:', error))
    return () => {
      disposed = true
    }
  }, [initialized, hasIcons, gridReady])

  useEffect(() => {
    if (!initialized || typeof document === 'undefined') return
    const owner = mountPolicies()
    const stopMode = subscribeSettings(
      ['windowMode'],
      async (_, current) => {
        const mode = await peekSetting('windowMode')
        if (mode && current() && mode !== useIconStore.getState().windowMode)
          useIconStore.setState({ windowMode: mode })
      },
      () => false
    )
    const stops = (['launchpadOpenFocusTarget', 'autoExtractThemeColor'] as const).map(
      async key => {
        let changed = false
        const stop = await onSettingChange(key, value => {
          changed = true
          owner.accept(key, value)
        })
        const initial = await peekSetting(key).catch(() => null)
        if (!changed && initial !== null) owner.accept(key, initial)
        return stop
      }
    )
    for (const stop of stops) void stop.catch(() => {})
    return () => {
      owner.dispose()
      stopMode?.()
      for (const stop of stops) void stop.then(dispose => dispose()).catch(() => {})
    }
  }, [initialized])

  const applyLaunchpadOpenFocus = useCallback(async () => {
    try {
      const target = openFocusPolicy() ?? (await getSetting('launchpadOpenFocusTarget'))
      window.requestAnimationFrame(() => {
        if (!launchpadSurfaceRef.current) return
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
        if (target === 'search') {
          focusLaunchpadSearchInput(searchInputRef.current, launchpadSurfaceRef.current, false)
          return
        }
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        launchpadSurfaceRef.current.focus({ preventScroll: true })
      })
    } catch (error) {
      console.error('Failed to apply launchpad open focus target:', error)
    }
  }, [searchInputRef])

  useEffect(() => {
    const unlisten = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused) return
      if (bypassNextFocusGuardRef.current) {
        bypassNextFocusGuardRef.current = false
        suppressBackgroundClickUntilRef.current = 0
      } else {
        suppressBackgroundClickUntilRef.current = performance.now() + EXTERNAL_SHOW_CLICK_GUARD_MS
      }
      void syncExternalState()
    })
    return () => {
      unlisten.then(fn => fn())
    }
  }, [syncExternalState])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    void getCurrentWindow()
      .listen<MainWindowAppearanceSyncPayload>(MAIN_WINDOW_APPEARANCE_SYNC_EVENT, event => {
        const nextAppearance: Partial<{ iconCornerRadius: number; iconOpacity: number }> = {}
        if (typeof event.payload?.iconCornerRadius === 'number') {
          nextAppearance.iconCornerRadius = event.payload.iconCornerRadius
        }
        if (typeof event.payload?.iconOpacity === 'number') {
          nextAppearance.iconOpacity = event.payload.iconOpacity
        }
        if (Object.keys(nextAppearance).length > 0) {
          useIconStore.setState(nextAppearance)
          return
        }
        void syncWindowAppearance()
      })
      .then(fn => {
        if (disposed) fn()
        else unlisten = fn
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [syncWindowAppearance])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    void getCurrentWindow()
      .listen<'onboarding' | null>(LAUNCHPAD_SHOWN_EVENT, async ({ payload }) => {
        if (payload !== 'onboarding') {
          await applyLaunchpadOpenFocus()
          return
        }
        try {
          const setup = await readOnboardingState()
          if (!disposed) await openOnboarding(setup)
        } catch (error) {
          console.error('Failed to reopen onboarding:', error)
          toast.error(translate('无法打开引导页，请重试。'))
        }
      })
      .then(fn => {
        if (disposed) fn()
        else unlisten = fn
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [applyLaunchpadOpenFocus, openOnboarding, toast])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    void getCurrentWindow()
      .listen<WindowPersistentSyncPayload>(WINDOW_PERSISTENT_SYNC_EVENT, event => {
        const enabled = Boolean(event.payload?.enabled)
        setWindowPersistentEnabled(enabled)
        void getSavedWindowStyle()
          .then(style => applyWindowStyle(style, enabled))
          .catch(error => {
            console.error('Failed to sync launchpad window style after persistent change:', error)
          })
        if (!enabled) bypassNextFocusGuardRef.current = true
      })
      .then(fn => {
        if (disposed) fn()
        else unlisten = fn
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    void getCurrentWindow()
      .listen(SETTINGS_RETURNED_TO_MAIN_EVENT, () => {
        bypassNextFocusGuardRef.current = true
        suppressBackgroundClickUntilRef.current = 0
      })
      .then(fn => {
        if (disposed) fn()
        else unlisten = fn
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | null = null
    void getCurrentWindow()
      .listen<LaunchpadLayoutResetPayload>(LAUNCHPAD_LAYOUT_RESET_EVENT, event => {
        const previousKeys = new Set(useIconStore.getState().icons.map(buildIconSelectionKey))
        setLayoutResetToken(current => current + 1)
        void (async () => {
          await syncExternalState()
          if (event.payload?.placeNewIcons !== true) return
          const currentKeys = useIconStore.getState().icons.map(buildIconSelectionKey)
          onNewIconsImported(findNewlyAddedIconKeys(previousKeys, currentKeys))
        })()
      })
      .then(fn => {
        if (disposed) fn()
        else unlisten = fn
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [onNewIconsImported, setLayoutResetToken, syncExternalState])

  const requestCloseLaunchpad = useCallback(() => {
    void invoke('toggle_window').catch(error => {
      console.error('Failed to hide launchpad window:', error)
    })
  }, [])

  const handleMinimizeWindow = useCallback(() => {
    void getCurrentWindow()
      .minimize()
      .catch(error => console.error('Failed to minimize launchpad window:', error))
  }, [])

  const handleToggleAlwaysOnTop = useCallback(() => {
    const nextEnabled = !mainWindowAlwaysOnTopEnabled
    void invoke<boolean>('set_main_window_always_on_top_enabled', { enabled: nextEnabled })
      .then(setMainWindowAlwaysOnTopEnabled)
      .catch(error => {
        console.error('Failed to update launchpad always-on-top state:', error)
      })
  }, [mainWindowAlwaysOnTopEnabled])

  const handleToggleDesktopTile = useCallback(() => {
    const nextEnabled = !desktopTileEnabled
    void setDesktopTileMode(nextEnabled).catch(error => {
      console.error('Failed to update desktop tile mode:', error)
      toast.error(translate('无法切换桌面磁贴模式：{error}', { error: String(error) }), {
        key: 'desktop-tile-mode',
        title: translate('桌面磁贴'),
      })
    })
  }, [desktopTileEnabled, setDesktopTileMode, toast])

  const handleCenterDesktopTile = useCallback(() => {
    void invoke('center_desktop_tile').catch(error =>
      console.error('Failed to center desktop tile:', error)
    )
  }, [])

  const handleWindowTopDragStart = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    const target = event.target
    const element =
      target instanceof Element ? target : target instanceof Node ? target.parentElement : null
    if (
      element?.closest(
        'button, a, input, textarea, select, [role="button"], [data-no-window-drag="true"]'
      )
    ) {
      return
    }
    event.stopPropagation()
    void invoke('start_main_window_drag').catch(error =>
      console.error('Failed to start dragging launchpad window:', error)
    )
  }

  const openSettings = async () => {
    const existing = await WebviewWindow.getByLabel('settings')
    if (existing) {
      await existing.destroy().catch(error => {
        console.error('Failed to dispose existing settings window:', error)
      })
      await waitForSettingsWindowDisposed()
    }
    try {
      // 由 Rust 侧的 builder 建窗：前端 WindowOptions 没有 icon 选项，自建窗口拿不到清晰的任务栏图标，
      // 也没有 builder 上 on_page_load 里延后挂任务栏按钮的钩子。create 是 async 命令，在工作线程建窗，
      // 再由同步的 activate 在主线程显示，执行模型和之前的 new WebviewWindow 一致。
      await invoke('create_settings_window', { returnToMain: true, tab: null })
      await invoke('activate_settings_window')
    } catch (error) {
      console.error('Failed to open settings window:', error)
      toast.error(translate('无法打开设置窗口，请重试。'), {
        key: 'settings-window',
        title: translate('设置'),
      })
    }
  }

  return {
    applyLaunchpadOpenFocus,
    onInitialGridReady: replacementMode && !gridReady ? markGridReady : undefined,
    handleMinimizeWindow,
    handleToggleAlwaysOnTop,
    handleToggleDesktopTile,
    handleCenterDesktopTile,
    handleWindowTopDragStart,
    isBackgroundCloseSuppressed: () => performance.now() < suppressBackgroundClickUntilRef.current,
    launchpadSurfaceRef,
    mainWindowAlwaysOnTopEnabled,
    desktopTileEnabled,
    desktopTileBusy,
    openSettings,
    requestCloseLaunchpad,
    windowPersistentEnabled,
  }
}
