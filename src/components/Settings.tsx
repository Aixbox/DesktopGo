import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { cn } from '@/lib/utils'
import { HIDDEN_ICON_MANAGER_TAB } from '@/lib/hiddenIcons'
import { mountBackupGate } from './ai/product/backup/gate'
import { productTarget } from './ai/product/navigation'
import { translate, useI18n } from '@/lib/i18n'
import { NativeScrollArea } from '@/components/ui/native-scroll-area'
import { WindowTitlebar } from '@/components/ui/WindowTitlebar'
import { useToast } from '@/components/ui/toast'
import { useWindowFrame } from '@/components/ui/useWindowFrame'
import { UpdatePanel } from '@/components/settings/UpdatePanel'
import { Logo } from '@/components/Logo'
import { SettingsSearch } from '@/components/settings/SettingsSearch'
import { locateSetting } from '@/components/settings/settingsSearchLocation'
import type { SettingsNavKey } from '@/components/settings/settingsSearchCatalog'
import { SearchSettingsPanel } from '@/components/search/SearchSettingsPanel'
import {
  Settings as SettingsIcon,
  RefreshCw,
  Info,
  Images,
  History,
  HardDriveDownload,
  LayoutTemplate,
  Search,
  Bot,
} from 'lucide-react'
import { AboutPanel } from '@/components/settings/AboutPanel'
import { BackupPanel } from '@/components/settings/BackupPanel'
import { AiSettingsPage } from '@/components/settings/AiSettingsPanel'
import { AI_WINDOW_EVENT, createEventInbox, type WindowEvent } from './ai/contracts'
import { aiTabTarget, navigationTarget, type SettingsTarget } from './settings/aiUsage/navigation'
import { SettingsEntry } from './settings/aiUsage/SettingsEntry'
import { GeneralSettingsPanel } from '@/components/settings/GeneralSettingsPanel'
import { IconManagerPanel } from '@/components/settings/IconManagerPanel'
import { LayoutLibraryPanel } from '@/components/settings/LayoutLibraryPanel'
import { OperationLogPanel } from '@/components/settings/OperationLogPanel'
import {
  shouldSkipReturnToMainOnClose,
  waitForWindowPersistentSync,
} from '@/components/settings/windowPersistentSync'

const NAV_ITEMS: { key: SettingsNavKey; label: string; icon: ReactNode }[] = [
  { key: 'settings', label: '设置', icon: <SettingsIcon className="w-4 h-4" /> },
  { key: 'search', label: '搜索', icon: <Search className="w-4 h-4" /> },
  { key: 'iconManager', label: '图标库', icon: <Images className="w-4 h-4" /> },
  { key: 'layoutLibrary', label: '布局库', icon: <LayoutTemplate className="w-4 h-4" /> },
  { key: 'operationLog', label: '操作日志', icon: <History className="w-4 h-4" /> },
  { key: 'ai', label: 'AI 助手', icon: <Bot className="w-4 h-4" /> },
  { key: 'backup', label: '备份与恢复', icon: <HardDriveDownload className="w-4 h-4" /> },
  { key: 'update', label: '更新', icon: <RefreshCw className="w-4 h-4" /> },
  { key: 'about', label: '关于', icon: <Info className="w-4 h-4" /> },
]

const NAV_CONTENT_WIDTH: Record<SettingsNavKey, string> = {
  settings: 'max-w-[1120px]',
  search: 'max-w-[1180px]',
  iconManager: 'max-w-[1240px]',
  layoutLibrary: 'max-w-[1120px]',
  operationLog: 'max-w-[1120px]',
  ai: 'max-w-[1120px]',
  backup: 'max-w-[1120px]',
  update: 'max-w-[1240px]',
  about: 'max-w-[1360px]',
}

function tabTarget(tab: string | null): SettingsTarget | null {
  const product = productTarget(tab)
  if (product) return product
  if (tab === HIDDEN_ICON_MANAGER_TAB) {
    return { navKey: 'iconManager' as const, setting: { id: tab } }
  }
  if (tab === 'launchpad-shortcut' || tab === 'search-shortcut') {
    return { navKey: 'settings' as const, setting: { id: tab } }
  }
  return tab === 'ai' ? { navKey: tab, setting: { id: 'ai-model-connection' } } : aiTabTarget(tab)
}

export function Settings() {
  const { language } = useI18n()
  useEffect(() => mountBackupGate(language === 'en'), [language])
  const toast = useToast()
  const initialTab = useMemo(() => new URLSearchParams(window.location.search).get('tab'), [])
  const [selectedSetting, setSelectedSetting] = useState<SettingsTarget | null>(() =>
    tabTarget(initialTab)
  )
  const [focused, setFocused] = useState<string>()
  const [activeNav, setActiveNav] = useState<SettingsNavKey>(
    () =>
      selectedSetting?.navKey ?? NAV_ITEMS.find(item => item.key === initialTab)?.key ?? 'settings'
  )
  const settingsMainRef = useRef<HTMLElement>(null)
  const navigate = useCallback((key: SettingsNavKey) => {
    setFocused(undefined)
    setSelectedSetting(null)
    setActiveNav(key)
  }, [])
  const openIconManager = useCallback(() => navigate('iconManager'), [navigate])
  const frame = useWindowFrame()
  const isClosingRef = useRef(false)
  const shouldReturnToMainOnClose = useMemo(() => {
    const params = new URLSearchParams(window.location.search)
    return params.get('returnToMain') === '1'
  }, [])
  const navItems = useMemo(
    () =>
      NAV_ITEMS.map(item => ({
        ...item,
        label: translate(item.label, undefined, language),
      })),
    [language]
  )

  const activeNavItem = navItems.find(item => item.key === activeNav) ?? navItems[0]

  useEffect(() => {
    const accept = createEventInbox()
    const unsubscribe = getCurrentWindow().listen<WindowEvent>(AI_WINDOW_EVENT, ({ payload }) => {
      if (payload?.kind !== 'navigate' || !accept(payload)) return
      const target = navigationTarget(payload.target)
      if (!target) return
      setFocused(target.setting.id)
      setSelectedSetting(target)
      setActiveNav(target.navKey)
    })
    const unlisten = getCurrentWindow().listen<string>('desktopgo:settings-tab', event => {
      const target = tabTarget(event.payload)
      const tab = target?.navKey ?? NAV_ITEMS.find(item => item.key === event.payload)?.key
      if (!tab) return
      setFocused(target?.setting.id)
      setSelectedSetting(target)
      setActiveNav(tab)
    })
    return () => {
      void unsubscribe.then(dispose => dispose())
      void unlisten.then(dispose => dispose())
    }
  }, [])

  useEffect(() => {
    const main = settingsMainRef.current
    if (!main || selectedSetting?.navKey !== activeNav) return
    const { id, fallbackId } = selectedSetting.setting
    if (!id || id === HIDDEN_ICON_MANAGER_TAB) {
      main.scrollTop = 0
      return
    }
    return locateSetting(main, id, fallbackId)
  }, [activeNav, selectedSetting])

  const closeSettingsWindow = useCallback(
    async (reopenOnboarding = false) => {
      if (isClosingRef.current) return

      isClosingRef.current = true
      try {
        await waitForWindowPersistentSync()
        await invoke('close_settings_window', {
          returnToMain:
            reopenOnboarding || (shouldReturnToMainOnClose && !shouldSkipReturnToMainOnClose()),
          reopenOnboarding,
        })
      } catch (e) {
        console.error('Failed to close settings window:', e)
        if (reopenOnboarding) toast.error(translate('无法打开引导页，请重试。'))
      } finally {
        isClosingRef.current = false
      }
    },
    [shouldReturnToMainOnClose, toast]
  )

  useEffect(() => {
    let disposed = false
    let unlistenClose: (() => void) | null = null

    void getCurrentWindow()
      .onCloseRequested(event => {
        if (isClosingRef.current) return
        event.preventDefault()
        void closeSettingsWindow()
      })
      .then(fn => {
        if (disposed) {
          fn()
          return
        }
        unlistenClose = fn
      })

    return () => {
      disposed = true
      unlistenClose?.()
    }
  }, [closeSettingsWindow])

  return (
    <div
      data-window-expanded={frame.isMaximized}
      className="settings-shell flex h-full w-full overflow-hidden text-foreground"
    >
      <aside className="settings-sidebar-surface flex w-48 shrink-0 flex-col">
        <div
          {...frame.dragRegion}
          className="flex h-12 shrink-0 cursor-grab items-center px-4 active:cursor-grabbing"
        >
          <Logo iconSize={20} textSize="sm" className="shrink-0" />
        </div>

        <nav className="flex min-h-0 flex-1 flex-col px-3 py-3">
          <SettingsSearch
            onSelect={result => {
              setFocused(result.setting.id)
              setSelectedSetting(result)
              setActiveNav(result.navKey)
            }}
          />
          <ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
            {navItems.map(item => (
              <li key={item.key}>
                <button
                  type="button"
                  aria-current={activeNav === item.key ? 'page' : undefined}
                  onClick={() => navigate(item.key)}
                  className={`settings-nav-item flex w-full items-center gap-2.5 rounded-menu-item border px-3 py-2 text-sm transition-colors cursor-pointer ${
                    activeNav === item.key
                      ? 'settings-nav-item-active border-transparent text-foreground font-medium'
                      : 'border-transparent text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {item.icon}
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <WindowTitlebar frame={frame} onClose={() => void closeSettingsWindow()}>
          <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
            {translate('设置 / {label}', { label: activeNavItem.label })}
          </p>
        </WindowTitlebar>

        {['settings', 'search', 'iconManager'].includes(activeNav) && (
          <div className="px-6">
            <SettingsEntry
              key={`${activeNav}:${focused}:${selectedSetting?.contextKey}`}
              current={focused}
              contextKey={
                focused === selectedSetting?.setting.id ? selectedSetting?.contextKey : undefined
              }
              english={language === 'en'}
            />
          </div>
        )}
        <NativeScrollArea asChild>
          <main
            ref={settingsMainRef}
            onFocusCapture={event =>
              setFocused(event.target.closest<HTMLElement>('[data-setting-id]')?.dataset.settingId)
            }
            className="settings-content-surface settings-main-scroll min-h-0 flex-1 overflow-y-auto rounded-tl-4xl border-l border-t border-border/80 bg-background px-6 py-6 xl:px-8"
          >
            <div className={cn('mx-auto w-full', NAV_CONTENT_WIDTH[activeNav])}>
              {activeNav === 'settings' && (
                <GeneralSettingsPanel onReopenOnboarding={() => void closeSettingsWindow(true)} />
              )}
              {activeNav === 'search' && (
                <SearchSettingsPanel onOpenIconLibrary={openIconManager} />
              )}
              {activeNav === 'iconManager' && (
                <IconManagerPanel target={selectedSetting?.setting} />
              )}
              {activeNav === 'layoutLibrary' && <LayoutLibraryPanel />}
              {activeNav === 'operationLog' && <OperationLogPanel />}
              {activeNav === 'ai' && (
                <AiSettingsPage target={selectedSetting} onSelect={setSelectedSetting} />
              )}
              {activeNav === 'backup' && <BackupPanel />}
              {activeNav === 'update' && <UpdatePanel />}
              {activeNav === 'about' && <AboutPanel />}
            </div>
          </main>
        </NativeScrollArea>
      </div>
    </div>
  )
}
