import { Suspense, lazy, useMemo } from 'react'
import { PreviewSettings } from '../ai/preview/store'
import type { GridTarget } from '../ai/preview/protocol'
const legacyOverlay = {}
import { Import, Plus, RefreshCw, Wand2 } from 'lucide-react'
import { translate } from '@/lib/i18n'
import type { DesktopIcon, LaunchpadGridViewMode } from '@/types'
import type { PersistedLayout } from '../icon-grid/model'
import type { LaunchpadImportPlacementRequest } from '@/components/launchpad/useLaunchpadIconImportController'
import { loadIconGrid, loadScrollableIconGrid } from '@/components/launchpad/launchpadGridChunks'
import { Button } from '@/components/ui/button'
import { RunningAppStatesContext, useRunningAppStates } from './useRunningAppStates'
import { LaunchpadDrawer } from './LaunchpadDrawer'

const ScrollableIconGrid = lazy(() =>
  loadScrollableIconGrid().then(module => ({ default: module.ScrollableIconGrid }))
)
const IconGrid = lazy(() => loadIconGrid().then(module => ({ default: module.IconGrid })))

interface LaunchpadIconAreaProps {
  onCloseDrawer?: () => void
  onInitialGridReady?: () => void
  loading: boolean
  /** 图标库加载错误（icons 为空且出错时展示重试界面）。 */
  error: string | null
  icons: DesktopIcon[]
  onRetry: () => void
  gridViewMode: LaunchpadGridViewMode
  layoutResetToken: number
  previewLayout?: PersistedLayout
  previewSettings?: GridTarget
  previewLocked?: boolean
  onPreviewChange?: (layout: PersistedLayout) => void
  sidebarCompact: boolean
  onSidebarCompactChange: (compact: boolean) => void
  importPlacementRequest: LaunchpadImportPlacementRequest | null
  addIconDisabled: boolean
  onAddIcon: () => void
  onQuickImport: () => void
  /** 布局库尚未选择预览版本时锁住原布局。 */
  interactionLocked?: boolean
  /** 翻页指示器要避开的底部高度（布局抽屉）。 */
  paginationBottom?: number
}

/**
 * 启动台主区的内容状态机：加载中 / 加载失败重试 / 空态引导 / 滚动布局 / 分页布局。
 */
export function LaunchpadIconArea({
  onCloseDrawer,
  onInitialGridReady,
  loading,
  error,
  icons: source,
  previewSettings,
  previewLocked,
  onRetry,
  gridViewMode,
  layoutResetToken,
  previewLayout,
  onPreviewChange,
  sidebarCompact,
  onSidebarCompactChange,
  importPlacementRequest,
  addIconDisabled,
  onAddIcon,
  onQuickImport,
  interactionLocked = false,
  paginationBottom = 0,
}: LaunchpadIconAreaProps) {
  const previewing = !!previewLayout
  const icons = useMemo(
    () => (previewing ? source.map(icon => ({ ...icon, drag_out_kind: null })) : source),
    [previewing, source]
  )
  const runningAppStates = useRunningAppStates(icons)
  const iconArea = (
    <div
      className="relative flex h-full min-h-0 items-center justify-center"
      data-layout-preview={previewLayout ? 'true' : undefined}
      inert={previewLocked}
      onKeyDownCapture={
        previewLayout
          ? event => {
              if (
                ['ContextMenu', 'F10', 'F2', 'Delete'].includes(event.key) ||
                (event.ctrlKey && ['v', 'x'].includes(event.key.toLowerCase()))
              ) {
                event.preventDefault()
                event.stopPropagation()
              }
            }
          : undefined
      }
      onDragStartCapture={previewLayout ? event => event.preventDefault() : undefined}
      onContextMenuCapture={
        previewLayout
          ? event => {
              event.preventDefault()
              event.stopPropagation()
            }
          : undefined
      }
      onClickCapture={
        previewLayout
          ? event => {
              const target = event.target as Element
              if (
                target.closest(
                  'button[data-selection-key], [data-dock-item]:not([data-dock-key^="folder:"])'
                )
              ) {
                event.preventDefault()
                event.stopPropagation()
              }
            }
          : undefined
      }
    >
      {loading ? (
        <div className="flex items-center gap-3">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-foreground/40 border-t-foreground" />
          <span className="launchpad-wallpaper-text text-lg text-foreground/70">
            {translate('Loading...')}
          </span>
        </div>
      ) : error && icons.length === 0 ? (
        <div role="alert" className="flex max-w-md flex-col items-center gap-3 px-6 text-center">
          <div className="space-y-1">
            <p className="launchpad-wallpaper-text text-sm font-medium text-foreground">
              {translate('图标库加载失败，请重试。')}
            </p>
            <p
              className="launchpad-wallpaper-text break-words text-xs leading-5 text-muted-foreground"
              title={error}
            >
              {translate('现有布局不会被修改。')}
            </p>
          </div>
          <Button type="button" size="sm" onClick={onRetry}>
            <RefreshCw className="h-4 w-4" />
            {translate('重试')}
          </Button>
        </div>
      ) : icons.length === 0 && !previewLayout ? (
        <div className="flex max-w-md flex-col items-center gap-4 px-6 text-center">
          <div className="flex h-28 w-44 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-foreground/30 bg-background/35 text-foreground/55 backdrop-blur-sm">
            <Import className="h-6 w-6" />
            <span className="launchpad-wallpaper-text text-xs">
              {translate('把图标拖到这里导入')}
            </span>
          </div>
          <div className="space-y-1">
            <p className="launchpad-wallpaper-text text-sm font-medium text-foreground">
              {translate('启动台还是空的')}
            </p>
            <p className="launchpad-wallpaper-text text-xs leading-5 text-muted-foreground">
              {translate(
                '从桌面或资源管理器把应用、快捷方式或文件拖进窗口即可导入，也可以手动添加。'
              )}
            </p>
            <p className="launchpad-wallpaper-text text-xs leading-5 text-muted-foreground">
              {translate('还可以一键扫描已安装的应用，批量导入常用软件。')}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button type="button" size="sm" onClick={onQuickImport} disabled={addIconDisabled}>
              <Wand2 className="h-4 w-4" />
              {translate('快捷导入')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onAddIcon}
              disabled={addIconDisabled}
            >
              <Plus className="h-4 w-4" />
              {translate('添加图标')}
            </Button>
          </div>
        </div>
      ) : gridViewMode === 'scroll' ? (
        <Suspense
          fallback={
            <div className="flex items-center gap-3">
              <div className="h-6 w-6 animate-spin rounded-full border-2 border-foreground/40 border-t-foreground" />
              <span className="launchpad-wallpaper-text text-lg text-foreground/70">
                {translate('Loading...')}
              </span>
            </div>
          }
        >
          <ScrollableIconGrid
            key={previewLayout ? 'preview' : 'live'}
            previewLayout={previewLayout}
            onPreviewChange={onPreviewChange}
            onInitialGridReady={onInitialGridReady}
            icons={icons}
            layoutResetToken={layoutResetToken}
            sidebarCompact={sidebarCompact}
            onSidebarCompactChange={onSidebarCompactChange}
            importPlacementRequest={importPlacementRequest}
            addIconDisabled={addIconDisabled || Boolean(previewLayout)}
            onAddIcon={onAddIcon}
          />
        </Suspense>
      ) : (
        <Suspense
          fallback={
            <span className="launchpad-wallpaper-text text-sm text-foreground/70">
              {translate('Loading...')}
            </span>
          }
        >
          <IconGrid
            key={previewLayout ? 'preview' : 'live'}
            previewLayout={previewLayout}
            onPreviewChange={onPreviewChange}
            onInitialGridReady={onInitialGridReady}
            icons={icons}
            layoutResetToken={layoutResetToken}
            importPlacementRequest={importPlacementRequest}
            paginationBottom={paginationBottom}
            interactionLocked={interactionLocked}
          />
        </Suspense>
      )}
    </div>
  )
  return (
    <RunningAppStatesContext.Provider value={runningAppStates}>
      <PreviewSettings.Provider value={previewLayout ? (previewSettings ?? legacyOverlay) : null}>
        {iconArea}
        {onCloseDrawer && (
          <div
            className="contents"
            onClickCapture={
              previewLayout
                ? e => {
                    if ((e.target as Element).closest('[data-selection-key]')) {
                      e.preventDefault()
                      e.stopPropagation()
                    }
                  }
                : undefined
            }
          >
            <LaunchpadDrawer onClose={onCloseDrawer} />
          </div>
        )}
      </PreviewSettings.Provider>
    </RunningAppStatesContext.Provider>
  )
}
