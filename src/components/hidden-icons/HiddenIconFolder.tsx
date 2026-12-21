import { useRef, useState, useCallback, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { HIDDEN_ICON_MANAGER_TAB, hiddenIcons } from '@/lib/hiddenIcons'
import { translate } from '@/lib/i18n'
import { useIconStore } from '@/stores/iconStore'
import { ICON_SIZE_CONFIG, getIconGridRowHeight } from '@/types'
import type { IconItem } from '../icon-grid/model'
import { useFolderGridMeasurement } from '../icon-grid/hooks/useFolderGridMeasurement'
import { FolderModalView } from '../icon-grid/views/FolderModalView'
import {
  FOLDER_MODAL_MAX_WIDTH,
  FOLDER_MODAL_MAX_HEIGHT,
} from '../icon-grid/views/folderVisualPolicy'
import { useToast } from '../ui/toast'
import { useVisibilityRefresh } from './useHiddenAccess'

const noop = () => {}
const empty = new Set<string>()

function useHiddenItems(access: string, size: number) {
  const [items, setItems] = useState<IconItem[]>()
  const version = useRef(0)
  const toast = useToast()
  const refresh = useCallback(async () => {
    const request = ++version.current
    try {
      const icons = await hiddenIcons.list(access, size)
      if (version.current === request && hiddenIcons.snapshot().access === access) {
        setItems(icons.map(icon => ({ kind: 'icon', key: icon.id, icon })))
      }
    } catch {
      if (hiddenIcons.snapshot().access !== access) return
      hiddenIcons.lock()
      toast.error(translate('加载隐藏图标失败，请重新解锁。'))
    }
  }, [access, size, toast])
  useVisibilityRefresh(refresh, true)
  return items
}

function useHiddenActions() {
  const toast = useToast()
  async function manage() {
    hiddenIcons.lock()
    try {
      await invoke('create_settings_window', { returnToMain: true, tab: HIDDEN_ICON_MANAGER_TAB })
      await invoke('activate_settings_window')
    } catch {
      toast.error(translate('无法打开设置窗口，请重试。'))
    }
  }
  function activate(item: IconItem) {
    hiddenIcons.lock()
    void useIconStore
      .getState()
      .launchApp(item.icon.path)
      .catch(() => {
        toast.error(translate('无法启动图标，请检查目标。'))
      })
  }
  return { activate, manage }
}

export function HiddenIconFolder({ access }: { access: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const iconSize = useIconStore(store => store.iconSize)
  const titleLines = useIconStore(store => store.titleLineCount)
  const { columnWidth, logicalSize } = ICON_SIZE_CONFIG[iconSize]
  const items = useHiddenItems(access, logicalSize)
  const { activate, manage } = useHiddenActions()
  const children = items ?? []
  const grid = useFolderGridMeasurement({
    open: true,
    renderOrderLength: children.length,
    columnWidth,
    rowHeight: getIconGridRowHeight(iconSize, titleLines),
  })
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  // 让面板与遮罩一起继承启动台的材质规则，仍由 showModal 管理焦点和交互。
  return createPortal(
    <dialog
      ref={dialog}
      data-hidden-folder
      aria-label={translate('隐藏图标')}
      onCancel={hiddenIcons.lock}
      onKeyDown={event => event.stopPropagation()}
      className="window-portal-overlay bg-transparent text-foreground"
    >
      <FolderModalView
        {...grid}
        launchOnly
        openFolder={{
          id: 'hidden-icons',
          kind: 'folder',
          size: '1x1',
          name: translate('隐藏图标'),
          children,
        }}
        folderPanelRef={panel}
        folderRenderOrder={children.map(item => item.key)}
        folderItemById={new Map(children.map(item => [item.key, item]))}
        maxModalWidth={FOLDER_MODAL_MAX_WIDTH}
        maxModalHeight={FOLDER_MODAL_MAX_HEIGHT}
        onClose={hiddenIcons.lock}
        onManageHiddenIcons={manage}
        onBackdropClose={hiddenIcons.lock}
        onPanelPointerDown={event => event.stopPropagation()}
        onPanelClick={noop}
        onActivateIcon={activate}
        onExitComplete={noop}
        selectionMode={false}
        selectedSet={empty}
        hiddenItemIds={empty}
        onToggleSelectIcon={noop}
        dragContext={null}
        bindFolderTileRef={noop}
        onFolderTilePointerDown={noop}
        onTileClickCapture={noop}
        emptyContent={
          <p className="col-span-full p-4 text-sm text-muted-foreground">
            {translate(items ? '还没有隐藏图标' : '图标库加载中...')}
          </p>
        }
      />
    </dialog>,
    document.querySelector('.launchpad-bg') ?? document.body
  )
}
