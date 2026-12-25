import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { translate, useI18n } from '@/lib/i18n'
import type { OnboardingState } from '@/lib/onboarding'
import { useSearchResultLaunch } from '@/components/search/useSearchResultLaunch'
import { getSearchFilterLabel, getSearchFilterOptions } from '@/lib/search/filters'
import { searchSourceIncludesFiles, type SearchSource } from '@/lib/search/scope'
import { useSearchPreview } from '@/lib/search/useSearchPreview'
import { useShortcutSearchResults } from '@/lib/search/useShortcutSearchResults'
import { useSearchScopeChange } from '@/lib/search/useSearchScopeChange'
import {
  getUnifiedSelectedShortcutIndex,
  handleSearchNavigation,
  shouldUseShortcutHorizontalNavigation,
} from '@/components/search/searchNavigation'
import { LaunchpadContextMenuContent } from '@/components/launchpad/LaunchpadContextMenuContent'
import { LaunchpadIconImportLayer } from '@/components/launchpad/LaunchpadIconImportLayer'
import { AppLaunchStatus } from '@/components/launchpad/AppLaunchStatus'
import { LaunchpadWindowControls } from '@/components/launchpad/LaunchpadWindowControls'
import { useLayoutRequests } from '@/components/launchpad/useLayoutRequests'
import { AiLayoutPreviewBar } from '@/components/launchpad/AiLayoutPreviewBar'
import { useLaunchpadAssistant } from '@/components/ai/useOpenAiWindow'
import { usePlanPreview } from './ai/preview/usePlanPreview'
import { LaunchpadIconArea } from '@/components/launchpad/LaunchpadIconArea'
import { LaunchpadSearchBar } from '@/components/launchpad/LaunchpadSearchBar'
import { LaunchpadSelectionToolbar } from '@/components/launchpad/LaunchpadSelectionToolbar'
import { useLaunchpadIconImportController } from '@/components/launchpad/useLaunchpadIconImportController'
import { useLaunchpadSurfaceInteractions } from '@/components/launchpad/useLaunchpadSurfaceInteractions'
import {
  openImportOnReplacement,
  useLaunchpadWindowController,
} from '@/components/launchpad/useLaunchpadWindowController'
import { useGridGeometryKey } from '@/components/icon-grid/hooks/useGridGeometryKey'
import { getPagedGridGeometrySuffix } from '@/components/icon-grid/domain/pagedGridMetrics'
import { AutomationHost } from './ai/automation'
import { AssistantLibraryDrawer } from '@/components/ai/conversation/LibraryDrawer'
import { libraryText } from '@/components/layout-library/messages'
import { LayoutNameDialog } from '@/components/layout-library/LayoutNameDialog'
import {
  LAYOUT_DRAWER_COLLAPSED_HEIGHT,
  LAYOUT_DRAWER_HEIGHT,
} from '@/components/layout-library/layoutLibrary'
import { useLayoutLibraryController } from '@/components/layout-library/useLayoutLibraryController'
import { useSearch } from '@/lib/search/useSearch'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { useIconStore } from '@/stores/iconStore'
import { useToast } from './ui/toast'
import { invalidateManualDeletion, requestManualDeletion } from './icons/manualDeletion'
import { HiddenIconLayer } from './hidden-icons/HiddenIconLayer'
import { useLaunchpadEntries } from './hidden-icons/useLaunchpadEntries'

const SearchPanel = lazy(() =>
  import('./search/SearchPanel').then(module => ({ default: module.SearchPanel }))
)

const QuickImportDialog = lazy(() =>
  import('./quick-import/QuickImportDialog').then(module => ({ default: module.QuickImportDialog }))
)

const loadOnboardingPage = () => import('./onboarding/OnboardingPage')
const OnboardingPage = lazy(loadOnboardingPage)
const HiddenEntryEditor = lazy(() => import('./hidden-icons/HiddenEntryEditor'))

const SEARCH_FLOATING_MENU_SELECTOR = '[data-search-floating-menu="true"]'

export function Launchpad() {
  const { language } = useI18n()
  const {
    icons,
    invalidIcons,
    loading,
    error: iconLoadError,
    fetchIcons,
    hydrateSettings,
    iconCornerRadius,
    iconOpacity,
    iconSize,
    titleLineCount,
    dockEnabled,
    windowMode,
    launchpadGridViewMode,
    selectionMode,
    selectedIconKeys,
    launchApp,
    enterSelectionMode,
    clearSelection,
    hideSelectedIcons,
    setSelectedIconKeys,
    customNames,
    clearCustomName,
    editRequestedIcon,
    clearIconEditRequest,
  } = useIconStore()
  const {
    entries,
    appearance,
    drawerModeEnabled,
    pending: entryPending,
  } = useLaunchpadEntries(icons, language)
  const editingHiddenEntry = Boolean(editRequestedIcon?.hiddenEntry)

  const invalidIconIds = useMemo(() => new Set(Object.keys(invalidIcons)), [invalidIcons])

  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--launchpad-icon-corner-radius', `${iconCornerRadius}%`)
    root.style.setProperty('--launchpad-icon-opacity', `${iconOpacity / 100}`)
  }, [iconCornerRadius, iconOpacity])

  const [isScrollSidebarCompact, setIsScrollSidebarCompact] = useState(false)
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null)

  const [searchSource, setSearchSource] = useState<SearchSource>('all')

  const {
    keyword,
    setKeyword,
    submitSearch,
    isKeywordCommitted,
    searchPending,
    hasCommittedQuery,
    loadedCount: searchLoadedCount,
    bestMatchCandidates: searchBestMatchCandidates,
    getItemAt: getSearchItemAt,
    setVisibleRange: setSearchVisibleRange,
    requestRange: requestSearchRange,
    loading: searchLoading,
    loadingMore: searchLoadingMore,
    error: searchError,
    runtimeState: searchRuntimeState,
    totalResults: searchTotalResults,
    selectedIndex,
    setSelectedIndex,
    moveSelection,
    resetResults: resetSearchResults,
    filter: searchFilter,
    setFilter: setSearchFilter,
    matchPath: searchMatchPath,
    setMatchPath: setSearchMatchPath,
    matchCase: searchMatchCase,
    setMatchCase: setSearchMatchCase,
    regex: searchRegex,
    setRegex: setSearchRegex,
    wholeWord: searchWholeWord,
    setWholeWord: setSearchWholeWord,
    sort: searchSort,
    setSort: setSearchSort,
    history: searchHistory,
    applyHistoryEntry,
    removeHistoryEntry,
    clearHistory,
    recordCurrentSearch,
    settings: searchSettings,
    reloadSettings: reloadSearchSettings,
    clear: clearSearch,
  } = useSearch({ enabled: searchSourceIncludesFiles(searchSource) })

  const filterMenuRef = useRef<HTMLDivElement | null>(null)
  const filterButtonRef = useRef<HTMLButtonElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const [isSearchPanelOpen, setIsSearchPanelOpen] = useState(false)
  const [searchPanelSession, setSearchPanelSession] = useState<number | null>(null)
  const [isSearchPreviewVisible, setIsSearchPreviewVisible] = useState(true)
  const [isFilterMenuOpen, setIsFilterMenuOpen] = useState(false)
  const [selectedIconResultIndex, setSelectedIconResultIndex] = useState(-1)
  const [combinedSelectedIndex, setCombinedSelectedIndex] = useState(-1)
  const [shortcutGridColumnCount, setShortcutGridColumnCount] = useState(1)
  const [layoutResetToken, setLayoutResetToken] = useState(0)
  const openSearchPanel = useCallback(() => {
    setSearchPanelSession(current => current ?? 0)
    setIsSearchPanelOpen(true)
  }, [])
  const [isQuickImportOpen, setIsQuickImportOpen] = useState(openImportOnReplacement)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [previewActive, setPreviewActive] = useState(false)
  const iconImport = useLaunchpadIconImportController({
    dropEnabled:
      !previewActive && !onboarding && !isQuickImportOpen && !editingHiddenEntry && !drawerOpen,
    icons,
    fetchIcons,
    customNames,
    clearCustomName,
    editRequestedIcon: editingHiddenEntry ? null : editRequestedIcon,
    clearIconEditRequest,
  })
  const addIconDialogOpen = iconImport.addIconDialogOpen || editingHiddenEntry
  const {
    handleAddIcons,
    handleCreateNewFile,
    importPlacementRequest,
    setImportPlacementRequest,
    isImportingDrop,
  } = iconImport
  const openQuickImport = () => {
    iconImport.prepareIconImport()
    setIsQuickImportOpen(true)
  }
  const currentLayoutGeometryKey = useGridGeometryKey(
    windowMode,
    iconSize,
    dockEnabled,
    launchpadGridViewMode === 'paged' ? getPagedGridGeometrySuffix(titleLineCount) : 'scroll'
  )
  const bumpLayoutToken = useCallback(() => {
    setLayoutResetToken(current => current + 1)
  }, [setLayoutResetToken])
  const closeSearchAndSelection = useCallback(() => {
    clearSelection()
    setDrawerOpen(false)
    setIsSearchPanelOpen(false)
    setIsFilterMenuOpen(false)
  }, [clearSelection])
  const openOnboarding = useCallback(
    async (setup: OnboardingState) => {
      await loadOnboardingPage()
      closeSearchAndSelection()
      // 重新挂载网格时，避免再次应用上一次导入的图标位置。
      setImportPlacementRequest(null)
      setOnboarding(setup)
    },
    [closeSearchAndSelection, setImportPlacementRequest]
  )
  const layoutLibrary = useLayoutLibraryController({
    currentGeometryKey: currentLayoutGeometryKey,
    gridViewMode: launchpadGridViewMode,
    fetchIcons,
    bumpLayoutToken,
    onBeforeOpen: closeSearchAndSelection,
  })
  const {
    isLayoutLibraryOpen,
    layoutPreviewId,
    layoutVersionsRefreshToken,
    layoutNameDialog,
    openLayoutLibrary,
    previewLayoutVersion,
    applyLayoutPreview,
    cancelLayoutPreview,
    submitLayoutName,
    openLayoutNameDialog,
    openLayoutRenameDialog,
    deleteLayoutVersion,
    closeLayoutNameDialog,
  } = layoutLibrary
  const blocked =
    Boolean(onboarding) ||
    isLayoutLibraryOpen ||
    drawerOpen ||
    selectionMode ||
    loading ||
    isImportingDrop ||
    addIconDialogOpen ||
    isQuickImportOpen
  const legacy = useLayoutRequests(blocked, bumpLayoutToken, closeSearchAndSelection)
  const plan = usePlanPreview(
    entries,
    blocked || !!legacy.preview || entryPending,
    closeSearchAndSelection,
    windowMode
  )
  const aiPreview = plan.view ?? legacy.preview
  const editPreview = plan.view?.edit ?? legacy.editPreview
  const dismissAiPreview = plan.view?.dismiss ?? legacy.dismiss
  const displayedMode = aiPreview?.scope ?? launchpadGridViewMode
  const layoutLocked = isLayoutLibraryOpen || Boolean(aiPreview)
  const toast = useToast()
  useLayoutEffect(() => {
    invalidateManualDeletion()
    return invalidateManualDeletion
  }, [layoutLocked])
  useLayoutEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setPreviewActive(!!aiPreview)
    })
    return () => {
      cancelled = true
    }
  }, [aiPreview])
  const drawerAvailable =
    (plan.view?.request.grid.drawerModeEnabled ?? drawerModeEnabled) &&
    !onboarding &&
    !selectionMode &&
    (!layoutLocked || plan.ready) &&
    !layoutNameDialog &&
    !isQuickImportOpen &&
    !addIconDialogOpen &&
    !isImportingDrop &&
    !iconImport.isExternalDragActive &&
    !iconImport.pendingDropDrafts.length
  useLayoutEffect(() => {
    if (!drawerOpen || drawerAvailable) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) setDrawerOpen(false)
    })
    return () => {
      cancelled = true
    }
  }, [drawerOpen, drawerAvailable])

  const openDrawer = () => {
    if (document.querySelector('[data-icon-dragging="true"], [data-folder-modal="true"]')) return
    setIsSearchPanelOpen(false)
    setIsFilterMenuOpen(false)
    setDrawerOpen(true)
  }
  const closeDrawer = useCallback(() => setDrawerOpen(false), [])
  const previewLayout = aiPreview?.layout ?? layoutLibrary.previewLayout
  const [layoutDrawerCollapsed, setLayoutDrawerCollapsed] = useState(false)
  const windowController = useLaunchpadWindowController({
    fetchIcons,
    hydrateSettings,
    reloadSearchSettings,
    searchInputRef,
    setLayoutResetToken,
    openOnboarding,
    onNewIconsImported: iconImport.requestImportPlacement,
  })
  const {
    handleMinimizeWindow,
    handleToggleAlwaysOnTop,
    handleToggleDesktopTile,
    handleCenterDesktopTile,
    handleWindowTopDragStart,
    isBackgroundCloseSuppressed,
    launchpadSurfaceRef,
    mainWindowAlwaysOnTopEnabled,
    desktopTileEnabled,
    desktopTileBusy,
    openSettings,
    requestCloseLaunchpad,
    windowPersistentEnabled,
  } = windowController
  // 布局抽屉展开时翻页指示器要抬到抽屉上方，折叠后按折叠高度算。
  const paginationBottom = isLayoutLibraryOpen
    ? (layoutDrawerCollapsed ? LAYOUT_DRAWER_COLLAPSED_HEIGHT : LAYOUT_DRAWER_HEIGHT) + 16
    : 0
  const enterAiOrganizeMode = useLaunchpadAssistant(
    launchpadGridViewMode,
    selectedIconKeys,
    closeSearchAndSelection,
    !!aiPreview
  )

  const handleEnterSelectionMode = useCallback(
    (initialKey?: string) => {
      setIsFilterMenuOpen(false)
      enterSelectionMode(initialKey)
    },
    [enterSelectionMode]
  )

  const searchFilterOptions = useMemo(() => {
    void language
    return getSearchFilterOptions()
  }, [language])
  const hasSearchKeyword = keyword.trim().length > 0
  const isSearchPanelVisible = isSearchPanelOpen && !selectionMode

  const { results: iconSearchResults, recordLaunch: recordShortcutLaunch } =
    useShortcutSearchResults(
      icons,
      invalidIconIds,
      keyword,
      searchSource,
      searchBestMatchCandidates,
      isSearchPanelVisible,
      searchSettings.bestMatchFolders
    )
  const surfaceInteractions = useLaunchpadSurfaceInteractions({
    selectionMode,
    selectedIconKeys,
    setSelectedIconKeys,
    clearSelection,
    enterSelectionMode: handleEnterSelectionMode,
    isInteractionLocked: layoutLocked || drawerOpen,
    hasSearchKeyword,
    isSearchPanelOpen: isSearchPanelVisible,
    closeSearchPanel: () => setIsSearchPanelOpen(false),
    windowMode,
    windowPersistentEnabled,
    isBackgroundCloseSuppressed,
    requestCloseLaunchpad,
  })
  const {
    handleBackgroundClick,
    handleBackgroundPointerCancel,
    handleBackgroundPointerDown,
    handleBackgroundPointerLeave,
    handleBackgroundPointerUp,
    handleSurfacePointerDownCapture,
    marquee,
  } = surfaceInteractions

  useEffect(() => {
    if (!isFilterMenuOpen) return

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      const clickedFilterButton = filterButtonRef.current?.contains(target) ?? false

      if (!filterMenuRef.current?.contains(target) && !clickedFilterButton) {
        setIsFilterMenuOpen(false)
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [isFilterMenuOpen])

  const effectiveSelectedIconResultIndex =
    searchSource !== 'everything' && isSearchPanelVisible && iconSearchResults.length > 0
      ? selectedIconResultIndex >= 0 && selectedIconResultIndex < iconSearchResults.length
        ? selectedIconResultIndex
        : 0
      : -1

  const effectiveCombinedSelectedIndex =
    combinedSelectedIndex >= 0
      ? combinedSelectedIndex
      : iconSearchResults.length > 0
        ? 0
        : selectedIndex >= 0
          ? iconSearchResults.length + selectedIndex
          : -1
  const unifiedSelectedShortcutIndex = getUnifiedSelectedShortcutIndex(
    effectiveCombinedSelectedIndex,
    iconSearchResults.length
  )

  const selectedSearchItem =
    searchSource === 'all' && unifiedSelectedShortcutIndex >= 0
      ? null
      : searchSource !== 'icons' && selectedIndex >= 0
        ? getSearchItemAt(selectedIndex)
        : null
  const selectedSearchPath = selectedSearchItem?.path ?? ''
  const selectedFilterLabel = getSearchFilterLabel(searchFilter)
  const {
    preview: searchPreview,
    loading: searchPreviewLoading,
    error: searchPreviewError,
    reset: resetSearchPreview,
  } = useSearchPreview({
    enabled: isSearchPanelVisible && isSearchPreviewVisible,
    path: selectedSearchPath,
  })

  const handleSearchSourceChange = useSearchScopeChange({
    currentSource: searchSource,
    setSource: setSearchSource,
    setSelectedIconIndex: setSelectedIconResultIndex,
    setSelectedFileIndex: setSelectedIndex,
    setCombinedIndex: setCombinedSelectedIndex,
    resetPreview: resetSearchPreview,
    resetFileResults: resetSearchResults,
    setFilterMenuOpen: setIsFilterMenuOpen,
  })

  const selectUnifiedSearchIndex = useCallback(
    (index: number) => {
      setCombinedSelectedIndex(index)
      if (index < iconSearchResults.length) {
        setSelectedIconResultIndex(index)
        return
      }

      const fileIndex = index - iconSearchResults.length
      setSelectedIconResultIndex(-1)
      setSelectedIndex(fileIndex)
    },
    [iconSearchResults.length, setSelectedIndex]
  )

  const selectUnifiedFileIndex = useCallback(
    (index: number) => {
      setSelectedIndex(index)
      setSelectedIconResultIndex(-1)
      setCombinedSelectedIndex(iconSearchResults.length + index)
    },
    [iconSearchResults.length, setSelectedIndex]
  )

  const { activateBestMatch, launchSearchItem } = useSearchResultLaunch({
    keyword,
    source: searchSource,
    filter: searchFilter,
    visible: isSearchPanelVisible,
    launchApp,
    recordCurrentSearch,
    recordShortcutLaunch,
    onSuccess: () => {
      setIsSearchPanelOpen(false)
      if (!desktopTileEnabled) setSearchPanelSession(current => (current ?? 0) + 1)
      setIsFilterMenuOpen(false)
      setSelectedIconResultIndex(-1)
      setCombinedSelectedIndex(-1)
      clearSearch()
      searchInputRef.current?.blur()
    },
  })

  const handleSearchNavigationKey = (
    key: string,
    preventDefault: () => void,
    allowHorizontalShortcutNavigation = true
  ) => {
    handleSearchNavigation({
      key,
      preventDefault,
      source: searchSource,
      hasKeyword: hasSearchKeyword,
      panelVisible: isSearchPanelVisible,
      openPanel: openSearchPanel,
      closePanel: () => setIsSearchPanelOpen(false),
      closeLaunchpad: requestCloseLaunchpad,
      clearSearch,
      iconResults: iconSearchResults,
      selectedIconIndex: effectiveSelectedIconResultIndex,
      setSelectedIconIndex: setSelectedIconResultIndex,
      activateIcon: item => void activateBestMatch(item),
      combinedSelectedIndex: effectiveCombinedSelectedIndex,
      fileCount: searchTotalResults > 0 ? searchTotalResults : searchLoadedCount,
      selectCombinedIndex: selectUnifiedSearchIndex,
      allowHorizontalShortcutNavigation,
      shortcutColumnCount: shortcutGridColumnCount,
      selectedFileIndex: selectedIndex,
      moveFileSelection: moveSelection,
      getFileAt: getSearchItemAt,
      requestFileRange: requestSearchRange,
      activateFile: path => void launchSearchItem(path),
      liveOnType: searchSettings.liveOnType,
      keywordCommitted: isKeywordCommitted,
      submitSearch,
      openOnEnter: searchSettings.openOnEnter,
    })
  }

  const handleSearchInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const isShortcutOnlySource = searchSource === 'icons'
    const allowHorizontalShortcutNavigation = shouldUseShortcutHorizontalNavigation({
      key: e.key,
      selectionStart: e.currentTarget.selectionStart,
      selectionEnd: e.currentTarget.selectionEnd,
      inputLength: e.currentTarget.value.length,
      hasExplicitResultSelection: isShortcutOnlySource
        ? selectedIconResultIndex >= 0
        : combinedSelectedIndex >= 0,
      hasVisibleShortcutSelection: isShortcutOnlySource
        ? effectiveSelectedIconResultIndex >= 0
        : unifiedSelectedShortcutIndex >= 0,
    })
    handleSearchNavigationKey(e.key, () => e.preventDefault(), allowHorizontalShortcutNavigation)
  }
  const handleDocumentSearchNavigation = useEffectEvent(handleSearchNavigationKey)

  useEffect(() => {
    if (!isSearchPanelOpen) {
      return
    }

    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const isSearchInput = target === searchInputRef.current
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true

      if (isSearchInput) {
        return
      }
      if (target?.closest(SEARCH_FLOATING_MENU_SELECTOR)) {
        return
      }
      if (isEditable) {
        return
      }

      handleDocumentSearchNavigation(event.key, () => event.preventDefault())
    }

    document.addEventListener('keydown', handleDocumentKeyDown)
    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown)
    }
  }, [isSearchPanelOpen])

  useEffect(() => {
    const handlePageEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (drawerOpen) return
      if (onboarding) {
        requestCloseLaunchpad()
        return
      }

      const target = event.target as HTMLElement | null
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true

      if (isEditable) return
      if (!aiPreview && target?.closest('[data-search-placeholder]')) return
      if (target?.closest(SEARCH_FLOATING_MENU_SELECTOR)) return
      if (target?.closest('[data-dock-menu="true"]')) return
      if (document.querySelector('[data-folder-modal="true"]')) return
      if (aiPreview) {
        event.preventDefault()
        dismissAiPreview()
        return
      }
      // 布局侧栏开着时，Esc 先退出预览，别顺手把启动台也关掉。
      if (isLayoutLibraryOpen) {
        event.preventDefault()
        void cancelLayoutPreview()
        return
      }
      if (isSearchPanelVisible || hasSearchKeyword) return

      requestCloseLaunchpad()
    }

    window.addEventListener('keydown', handlePageEscape)
    return () => {
      window.removeEventListener('keydown', handlePageEscape)
    }
  }, [
    aiPreview,
    cancelLayoutPreview,
    dismissAiPreview,
    drawerOpen,
    hasSearchKeyword,
    isLayoutLibraryOpen,
    isSearchPanelVisible,
    onboarding,
    requestCloseLaunchpad,
  ])

  const handleHideSelected = () => {
    if (selectedIconKeys.length === 0) return
    void hideSelectedIcons()
  }

  const handleDeleteSelected = () => {
    if (layoutLocked || !selectedIconKeys.length) return
    void requestManualDeletion({ selected: selectedIconKeys, icons }, message =>
      toast.error(message)
    )
  }

  if (onboarding) {
    return (
      <Suspense fallback={<div className="h-full bg-background" />}>
        <OnboardingPage
          initial={onboarding}
          onDragStart={handleWindowTopDragStart}
          onMinimize={handleMinimizeWindow}
          onClose={requestCloseLaunchpad}
          onComplete={chooseApps => {
            setOnboarding(null)
            if (chooseApps) openQuickImport()
            else void windowController.applyLaunchpadOpenFocus()
          }}
        />
      </Suspense>
    )
  }

  const editing = blocked || layoutLocked || entryPending || !!editRequestedIcon
  const automationBusy = editing || isSearchPanelVisible || desktopTileBusy
  return (
    <ContextMenu>
      <AutomationHost busy={automationBusy} onLayoutChanged={bumpLayoutToken} />
      {/* 自定义背景图层：位于启动台之前，因此模糊只作用于图片本身 */}
      <div className="launchpad-background-fill" aria-hidden="true" />
      <div className="launchpad-background-bleed" aria-hidden="true" />
      <div className="launchpad-background-layer" aria-hidden="true" />
      <ContextMenuTrigger asChild>
        <div
          ref={launchpadSurfaceRef}
          style={plan.bounds}
          data-plan-preview={plan.view ? 'true' : undefined}
          data-window-expanded={(plan.view?.request.grid.windowMode ?? windowMode) === 'fullscreen'}
          data-edit-mode={selectionMode ? 'true' : 'false'}
          tabIndex={-1}
          className={[
            'launchpad-bg relative flex h-full w-full select-none flex-col items-center justify-center overflow-hidden outline-none',
            displayedMode === 'scroll' ? 'launchpad-scroll-layout' : '',
            displayedMode === 'scroll' && isScrollSidebarCompact
              ? 'launchpad-scroll-sidebar-compact'
              : '',
          ].join(' ')}
          onPointerDownCapture={handleSurfacePointerDownCapture}
          onPointerDown={handleBackgroundPointerDown}
          onPointerUp={handleBackgroundPointerUp}
          onPointerCancel={handleBackgroundPointerCancel}
          onPointerLeave={handleBackgroundPointerLeave}
          // 布局预览期间连启动台自己的右键菜单也不给开，避免改网格模式把预览搅乱。
          onContextMenu={layoutLocked ? event => event.preventDefault() : undefined}
          onClick={handleBackgroundClick}
        >
          <LaunchpadWindowControls
            onOpenDrawer={drawerAvailable ? openDrawer : undefined}
            windowPersistentEnabled={windowPersistentEnabled}
            alwaysOnTopEnabled={mainWindowAlwaysOnTopEnabled}
            desktopTileEnabled={desktopTileEnabled}
            desktopTileBusy={desktopTileBusy}
            onToggleAi={enterAiOrganizeMode}
            onToggleAlwaysOnTop={aiPreview ? () => {} : handleToggleAlwaysOnTop}
            onToggleDesktopTile={aiPreview ? () => {} : handleToggleDesktopTile}
            onCenterDesktopTile={handleCenterDesktopTile}
            onMinimize={handleMinimizeWindow}
            onClose={() => {
              if (aiPreview) dismissAiPreview()
              requestCloseLaunchpad()
            }}
          />

          {windowPersistentEnabled || desktopTileEnabled ? (
            <div
              className="absolute inset-x-0 top-0 z-20 h-14"
              onPointerDown={handleWindowTopDragStart}
            />
          ) : null}

          <div className="flex min-h-0 w-full flex-1 items-center justify-start">
            <div className="relative h-full min-h-0 min-w-0 flex-1 rounded-r-2xl">
              {desktopTileEnabled ? <AppLaunchStatus /> : null}
              <div
                data-search-placeholder
                className={`launchpad-search-shell absolute inset-x-0 top-6 z-40 mx-auto w-full max-w-2xl px-6 transition-opacity ${
                  isLayoutLibraryOpen ? 'pointer-events-none opacity-35' : ''
                }`}
              >
                <div className="relative min-w-0">
                  {aiPreview ? (
                    <AiLayoutPreviewBar
                      id={aiPreview.id}
                      planNumber={aiPreview.planNumber}
                      onApply={plan.view?.apply}
                      disabled={!!plan.view && !plan.ready}
                      onDismiss={dismissAiPreview}
                      onEdit={enterAiOrganizeMode}
                    />
                  ) : selectionMode ? (
                    <LaunchpadSelectionToolbar
                      count={selectedIconKeys.length}
                      onAssistant={enterAiOrganizeMode}
                      onHide={handleHideSelected}
                      onDelete={handleDeleteSelected}
                      onCancel={clearSelection}
                    />
                  ) : (
                    <LaunchpadSearchBar
                      searchSource={searchSource}
                      keyword={keyword}
                      inputRef={searchInputRef}
                      onKeywordChange={value => {
                        setKeyword(value)
                        setCombinedSelectedIndex(-1)
                        if (!isSearchPanelOpen) {
                          openSearchPanel()
                        }
                      }}
                      onInputFocus={openSearchPanel}
                      onInputKeyDown={handleSearchInputKeyDown}
                      filterButtonRef={filterButtonRef}
                      filterMenuRef={filterMenuRef}
                      isFilterMenuOpen={isFilterMenuOpen}
                      onFilterToggle={() => setIsFilterMenuOpen(open => !open)}
                      filterOptions={searchFilterOptions}
                      filter={searchFilter}
                      selectedFilterLabel={selectedFilterLabel}
                      onFilterSelect={value => {
                        setCombinedSelectedIndex(-1)
                        setSearchFilter(value)
                        setIsFilterMenuOpen(false)
                      }}
                    />
                  )}
                </div>
              </div>

              {searchPanelSession !== null && !selectionMode && !aiPreview ? (
                <Suspense fallback={null}>
                  <SearchPanel
                    session={searchPanelSession}
                    source={searchSource}
                    keyword={keyword}
                    onSourceChange={handleSearchSourceChange}
                    visible={isSearchPanelOpen}
                    loading={searchLoading}
                    searchPending={searchPending}
                    loadingMore={searchLoadingMore}
                    error={searchError}
                    onRetry={submitSearch}
                    runtimeState={searchRuntimeState}
                    totalResults={searchTotalResults}
                    loadedCount={searchLoadedCount}
                    pageSize={searchSettings.maxResultsPerPage}
                    hasCommittedQuery={hasCommittedQuery}
                    getItemAt={getSearchItemAt}
                    selectedItem={selectedSearchItem}
                    selectedIndex={
                      searchSource === 'all' && unifiedSelectedShortcutIndex >= 0
                        ? -1
                        : selectedIndex
                    }
                    iconResults={iconSearchResults}
                    selectedIconIndex={
                      searchSource === 'all'
                        ? unifiedSelectedShortcutIndex
                        : effectiveSelectedIconResultIndex
                    }
                    onSelectIcon={index => {
                      if (searchSource === 'all') {
                        selectUnifiedSearchIndex(index)
                      } else {
                        setSelectedIconResultIndex(index)
                      }
                    }}
                    onActivateIcon={item => {
                      void activateBestMatch(item)
                    }}
                    onShortcutColumnCountChange={setShortcutGridColumnCount}
                    matchPath={searchMatchPath}
                    onMatchPathChange={setSearchMatchPath}
                    matchCase={searchMatchCase}
                    onMatchCaseChange={setSearchMatchCase}
                    regex={searchRegex}
                    onRegexChange={setSearchRegex}
                    wholeWord={searchWholeWord}
                    onWholeWordChange={setSearchWholeWord}
                    sort={searchSort}
                    onSortChange={setSearchSort}
                    history={searchHistory}
                    onHistorySelect={entry => {
                      setCombinedSelectedIndex(-1)
                      applyHistoryEntry(entry)
                    }}
                    onHistoryRemove={id => {
                      void removeHistoryEntry(id)
                    }}
                    onHistoryClear={() => {
                      void clearHistory()
                    }}
                    preview={searchPreview}
                    previewLoading={searchPreviewLoading}
                    previewError={searchPreviewError}
                    previewVisible={isSearchPreviewVisible}
                    onPreviewToggle={() => {
                      setIsSearchPreviewVisible(visible => !visible)
                    }}
                    onVisibleRangeChange={setSearchVisibleRange}
                    onSelect={index => {
                      if (searchSource === 'all') {
                        selectUnifiedFileIndex(index)
                      } else {
                        setSelectedIndex(index)
                      }
                    }}
                    openOnDoubleClick={searchSettings.openOnDoubleClick}
                    onActivate={item => {
                      void launchSearchItem(item.path)
                    }}
                  />
                </Suspense>
              ) : null}

              {marquee ? (
                <div
                  className="pointer-events-none fixed z-40 rounded-sm border border-primary/60 bg-primary/15 shadow-sm"
                  style={{
                    left: Math.min(marquee.startX, marquee.currentX),
                    top: Math.min(marquee.startY, marquee.currentY),
                    width: Math.abs(marquee.currentX - marquee.startX),
                    height: Math.abs(marquee.currentY - marquee.startY),
                  }}
                />
              ) : null}

              <LaunchpadIconArea
                key={aiPreview?.key}
                onCloseDrawer={drawerOpen && drawerAvailable ? closeDrawer : undefined}
                onInitialGridReady={windowController.onInitialGridReady}
                loading={(loading || entryPending) && !previewLayout}
                error={iconLoadError}
                icons={aiPreview?.icons ?? entries}
                previewLayout={previewLayout}
                previewSettings={plan.view?.request.grid}
                previewLocked={!!plan.view && !plan.ready}
                onPreviewChange={aiPreview ? editPreview : layoutLibrary.editPreview}
                onRetry={() => void fetchIcons()}
                gridViewMode={displayedMode}
                layoutResetToken={aiPreview ? 0 : layoutResetToken}
                sidebarCompact={isScrollSidebarCompact}
                onSidebarCompactChange={setIsScrollSidebarCompact}
                importPlacementRequest={previewLayout ? null : importPlacementRequest}
                addIconDisabled={!!aiPreview || isImportingDrop || addIconDialogOpen}
                onAddIcon={() => handleAddIcons()}
                onQuickImport={openQuickImport}
                interactionLocked={isLayoutLibraryOpen && !previewLayout}
                paginationBottom={paginationBottom}
              />
            </div>

            {isLayoutLibraryOpen ? (
              <AssistantLibraryDrawer
                currentGeometryKey={currentLayoutGeometryKey}
                previewId={layoutPreviewId}
                refreshToken={layoutVersionsRefreshToken}
                collapsed={layoutDrawerCollapsed}
                onToggleCollapsed={() => setLayoutDrawerCollapsed(current => !current)}
                onPreview={previewLayoutVersion}
                onApply={applyLayoutPreview}
                onCancel={cancelLayoutPreview}
                onSaveCurrent={openLayoutNameDialog}
                onRename={openLayoutRenameDialog}
                onDelete={deleteLayoutVersion}
              />
            ) : null}
          </div>
        </div>
      </ContextMenuTrigger>

      <LaunchpadContextMenuContent
        desktopTileEnabled={desktopTileEnabled}
        desktopTileBusy={desktopTileBusy}
        onToggleDesktopTile={handleToggleDesktopTile}
        onAiOrganize={enterAiOrganizeMode}
        addIconDisabled={isImportingDrop || addIconDialogOpen}
        onAddIcon={() => handleAddIcons()}
        onPaste={() => void iconImport.handlePasteFiles()}
        onCreateNewFile={kind => void handleCreateNewFile(kind)}
        onSelectIcons={handleEnterSelectionMode}
        onOpenLayoutLibrary={() => {
          setLayoutDrawerCollapsed(false)
          void openLayoutLibrary()
        }}
        onSaveLayout={openLayoutNameDialog}
        onOpenSettings={openSettings}
      />
      {layoutNameDialog ? (
        <LayoutNameDialog
          title={
            layoutNameDialog.mode === 'rename' ? translate('重命名布局') : translate('保存当前布局')
          }
          description={
            layoutNameDialog.mode === 'rename'
              ? translate('换个好记的名字，启动台的布局库里会同步显示。')
              : libraryText('给这份布局起个名字。')
          }
          initialName={layoutNameDialog.mode === 'rename' ? layoutNameDialog.initialName : ''}
          confirmLabel={
            layoutNameDialog.mode === 'rename' ? translate('重命名') : translate('保存')
          }
          onCancel={closeLayoutNameDialog}
          onConfirm={submitLayoutName}
        />
      ) : null}
      <HiddenIconLayer />
      <LaunchpadIconImportLayer controller={iconImport} />

      <Suspense fallback={null}>
        {editingHiddenEntry && (
          <HiddenEntryEditor initial={appearance} onClose={clearIconEditRequest} />
        )}
        {isQuickImportOpen ? (
          <QuickImportDialog
            open
            onOpenChange={setIsQuickImportOpen}
            onImported={() => iconImport.handleIconCreated()}
          />
        ) : null}
      </Suspense>
    </ContextMenu>
  )
}
