import { useRef, useState, useCallback, useLayoutEffect } from 'react'
import { Pencil, Eye } from 'lucide-react'
import { hiddenIcons } from '@/lib/hiddenIcons'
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
import { Button } from '../ui/button'
import { useToast } from '../ui/toast'
import { useVisibilityRefresh } from './useHiddenAccess'
import { HiddenIconEditor } from './HiddenIconEditor'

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
  return { items, refresh }
}

function useHiddenActions(access: string) {
  const toast = useToast()
  async function restore(item: IconItem) {
    try {
      await hiddenIcons.mutate('unhide', [{ id: item.key }], access)
    } catch {
      toast.error(translate('恢复图标失败，请重新解锁。'))
      hiddenIcons.lock()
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
  return { restore, activate }
}

export function HiddenIconFolder({ access }: { access: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const iconSize = useIconStore(store => store.iconSize)
  const titleLines = useIconStore(store => store.titleLineCount)
  const { columnWidth, logicalSize } = ICON_SIZE_CONFIG[iconSize]
  const { items, refresh } = useHiddenItems(access, logicalSize)
  const [editing, setEditing] = useState<IconItem | null>(null)
  const { restore, activate } = useHiddenActions(access)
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
  return (
    <dialog
      ref={dialog}
      aria-label={translate('隐藏图标')}
      onCancel={hiddenIcons.lock}
      onKeyDown={event => event.stopPropagation()}
      className="m-0 h-full max-h-none w-full max-w-none bg-transparent p-0 text-foreground backdrop:bg-transparent"
    >
      <FolderModalView
        {...grid}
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
        onBackdropClose={hiddenIcons.lock}
        onPanelPointerDown={event => event.stopPropagation()}
        onPanelClick={noop}
        onActivateIcon={activate}
        onEditIcon={setEditing}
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
        renderItemAction={item => (
          <div className="flex justify-center">
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              title={translate('编辑图标信息')}
              aria-label={translate('编辑 {name}', { name: item.icon.name })}
              onClick={() => setEditing(item)}
            >
              <Pencil />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              title={translate('恢复')}
              aria-label={translate('恢复 {name}', { name: item.icon.name })}
              onClick={() => void restore(item)}
            >
              <Eye />
            </Button>
          </div>
        )}
      />
      {editing && children.some(item => item.key === editing.key) && (
        <HiddenIconEditor
          access={access}
          icon={editing.icon}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      )}
    </dialog>
  )
}
