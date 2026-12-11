import { type ReactElement, type MouseEvent as ReactMouseEvent, useEffect, useState } from 'react'
import { EyeOff, FolderCog, Pencil, Play, Trash2 } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { shouldOpenCustomIconContextMenu } from '@/lib/iconContextMenu'
import { getSetting } from '@/lib/settingsStore'
import { useIconStore } from '@/stores/iconStore'
import type { DesktopIcon } from '@/types'
import { MenuItem, MenuSeparator, MenuShortcut } from '@/components/ui/menu'
import { FocusedItemMenu } from './FocusedItemMenu'
import { IconDragOutMenuItem } from './IconDragOutMenuItem'
import { GridItemSizeMenu } from '../icon-grid/views/GridItemSizeMenu'
import type { TileSize } from '../icon-grid/model'

interface IconContextMenuProps {
  icon: DesktopIcon
  children: ReactElement
  disabled?: boolean
  onOpen?: () => void
  resize?: { size: TileSize; onResize: (size: TileSize) => void }
}

export function IconContextMenu({
  icon,
  children,
  disabled = false,
  onOpen,
  resize,
}: IconContextMenuProps) {
  const {
    iconContextMenuMode,
    invalidIcons,
    deleteIcon,
    hideIcon,
    launchApp,
    requestIconEdit,
    showShellContextMenu,
  } = useIconStore()
  const isInvalid = !!invalidIcons?.[icon.id]

  // 菜单打开时读取文件操作设置，刷新删除文案与拖出入口。
  const [deleteSourceAll, setDeleteSourceAll] = useState(false)
  const [deleteSourceNew, setDeleteSourceNew] = useState(false)
  const [moveDroppedFiles, setMoveDroppedFiles] = useState(false)

  const refreshFileActionSettings = () => {
    void Promise.all([
      getSetting('deleteIconSourceFile'),
      getSetting('deleteNewFileSource'),
      getSetting('moveDroppedFiles'),
    ])
      .then(([all, newOnly, moveFiles]) => {
        setDeleteSourceAll(all)
        setDeleteSourceNew(newOnly)
        setMoveDroppedFiles(moveFiles)
      })
      .catch(e => console.error('Failed to load file action settings:', e))
  }

  useEffect(() => {
    refreshFileActionSettings()
  }, [])

  const openSystemMenu = () => {
    if (isInvalid) return
    void showShellContextMenu(icon)
  }

  // 该图标删除时是否会连同源文件：全局开关开启，或（仅新建开关开启且图标为新建创建）。
  const deleteSourceApplies = deleteSourceAll || (deleteSourceNew && icon.origin === 'new')

  const handleDelete = () => {
    const confirmed = window.confirm(
      deleteSourceApplies
        ? translate('确定要删除“{name}”吗？其源文件将被移入回收站。', { name: icon.name })
        : translate('确定要删除“{name}”吗？此操作无法撤销。', { name: icon.name })
    )
    if (!confirmed) return
    void deleteIcon(icon)
  }

  const handleContextMenuCapture = (event: ReactMouseEvent<HTMLElement>) => {
    if (disabled) {
      event.preventDefault()
      event.stopPropagation()
      return
    }

    if (isInvalid) return

    const shouldOpenCustomMenu = shouldOpenCustomIconContextMenu(
      iconContextMenuMode,
      event.shiftKey
    )

    if (shouldOpenCustomMenu) return

    event.preventDefault()
    event.stopPropagation()
    openSystemMenu()
  }

  const handleOpen = () => {
    if (isInvalid) return
    if (onOpen) {
      onOpen()
      return
    }
    void launchApp(icon.path)
  }

  return (
    <FocusedItemMenu
      trigger={children}
      disabled={disabled}
      label={icon.name}
      onOpen={refreshFileActionSettings}
      onContextMenuCapture={handleContextMenuCapture}
    >
      <MenuItem className="gap-2 px-2.5 py-2" onSelect={handleOpen} disabled={isInvalid}>
        <Play className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate(isInvalid ? '目标不可用' : '打开')}</span>
      </MenuItem>
      <MenuItem className="gap-2 px-2.5 py-2" onSelect={() => requestIconEdit(icon)}>
        <Pencil className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate('编辑图标信息')}</span>
      </MenuItem>
      {resize ? <GridItemSizeMenu label={translate('图标大小')} {...resize} /> : null}
      {moveDroppedFiles && icon.drag_out_kind ? (
        <IconDragOutMenuItem iconId={icon.id} kind={icon.drag_out_kind} />
      ) : null}
      <MenuItem
        className="gap-2 px-2.5 py-2"
        onSelect={() => {
          void hideIcon(icon)
        }}
      >
        <EyeOff className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate('从启动台隐藏')}</span>
      </MenuItem>
      <MenuItem
        className="gap-2 px-2.5 py-2 text-red-700 focus:bg-red-500/12 focus:text-red-800 dark:text-red-200 dark:focus:bg-red-500/25 dark:focus:text-red-100"
        onSelect={handleDelete}
      >
        <Trash2 className="h-4 w-4" aria-hidden="true" />
        <span>{deleteSourceApplies ? translate('删除（同时删除源文件）') : translate('删除')}</span>
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        className="gap-2 whitespace-nowrap px-2.5 py-2"
        onSelect={() => {
          window.setTimeout(openSystemMenu, 0)
        }}
        disabled={isInvalid}
      >
        <FolderCog className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate" title={translate('系统菜单')}>
          {translate('系统菜单')}
        </span>
        <MenuShortcut className="shrink-0 whitespace-nowrap tracking-normal">
          {translate(iconContextMenuMode === 'custom' ? 'Shift + 右键' : '右键')}
        </MenuShortcut>
      </MenuItem>
    </FocusedItemMenu>
  )
}
