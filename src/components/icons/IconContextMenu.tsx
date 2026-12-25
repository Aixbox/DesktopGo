import { type ReactElement, type MouseEvent as ReactMouseEvent, useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Copy, EyeOff, FolderCog, FolderOpen, Minus, Pencil, Play, Trash2 } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { shouldOpenCustomIconContextMenu } from '@/lib/iconContextMenu'
import { requestManualDeletion, type DeletePolicy } from './manualDeletion'
import { getSetting, setSetting } from '@/lib/settingsStore'
import { askAssistant } from '../ai/preview/entry'
import { useIconStore } from '@/stores/iconStore'
import type { DesktopIcon } from '@/types'
import { MenuItem, MenuSeparator, MenuShortcut } from '@/components/ui/menu'
import { useToast } from '@/components/ui/toast'
import { FocusedItemMenu } from './FocusedItemMenu'
import { IconDragOutMenuItem } from './IconDragOutMenuItem'
import { useIconDragOutEnabled } from './useIconDragOutEnabled'
import { GridItemSizeMenu } from '../icon-grid/views/GridItemSizeMenu'
import type { TileSize } from '../icon-grid/model'

interface IconContextMenuProps {
  icon: DesktopIcon
  children: ReactElement
  disabled?: boolean
  onOpen?: () => void
  variant?: 'icon' | 'search'
  resize?: { size: TileSize; onResize: (size: TileSize) => void }
}

export function IconContextMenu({
  icon,
  children,
  disabled = false,
  onOpen,
  variant = 'icon',
  resize,
}: IconContextMenuProps) {
  const revealLabel = variant === 'search' ? translate('打开所在文件夹') : undefined
  const handleContextMenuCapture = (event: ReactMouseEvent<HTMLElement>) => {
    const state = useIconStore.getState()
    if (!disabled) {
      if (icon.hiddenEntry) return
      if (variant === 'search' && icon.item_type === 'website') return
      if (state.invalidIcons[icon.id]) return
      if (shouldOpenCustomIconContextMenu(state.iconContextMenuMode, event)) return
    }
    event.preventDefault()
    event.stopPropagation()
    if (!disabled) void state.showShellContextMenu(icon, revealLabel)
  }

  return (
    <FocusedItemMenu
      trigger={children}
      disabled={disabled}
      label={icon.name}
      width={icon.hiddenEntry ? undefined : 304}
      onContextMenuCapture={handleContextMenuCapture}
    >
      {icon.hiddenEntry ? (
        <HiddenEntryActions icon={icon} onOpen={onOpen} resize={resize} />
      ) : (
        <IconMenuActions icon={icon} onOpen={onOpen} resize={resize} revealLabel={revealLabel} />
      )}
    </FocusedItemMenu>
  )
}

// FocusedItemMenu only mounts its children while open. Keep store subscriptions,
// setting reads and the menu tree out of the common path for every grid tile.
function HiddenEntryActions({
  icon,
  onOpen,
  resize,
}: Pick<IconContextMenuProps, 'icon' | 'onOpen' | 'resize'>) {
  const toast = useToast()
  const remove = async () => {
    try {
      await setSetting('showHiddenIconsEntry', false)
    } catch {
      toast.error(translate('设置保存失败，请稍后重试。'))
    }
  }
  return (
    <>
      <MenuItem
        className="gap-2 px-2.5 py-2"
        onSelect={() => (onOpen ? onOpen() : void useIconStore.getState().launchApp(icon.path))}
      >
        <Play className="h-4 w-4" />
        {translate('打开')}
      </MenuItem>
      <MenuItem
        className="gap-2 px-2.5 py-2"
        onSelect={() => useIconStore.getState().requestIconEdit(icon)}
      >
        <Pencil className="h-4 w-4" />
        {translate('编辑图标信息')}
      </MenuItem>
      {resize && <GridItemSizeMenu label={translate('图标大小')} {...resize} />}
      <MenuSeparator />
      <MenuItem className="gap-2 px-2.5 py-2" onSelect={remove}>
        <Minus className="h-4 w-4" />
        {translate('移除启动台入口')}
      </MenuItem>
    </>
  )
}

function IconMenuActions({
  icon,
  onOpen,
  resize,
  revealLabel,
}: Pick<IconContextMenuProps, 'icon' | 'onOpen' | 'resize'> & { revealLabel?: string }) {
  const {
    iconContextMenuMode,
    invalidIcons,
    hideIcon,
    launchApp,
    requestIconEdit,
    showShellContextMenu,
  } = useIconStore()
  const isInvalid = !!invalidIcons?.[icon.id]
  const toast = useToast()
  const fileActionsDisabled =
    isInvalid ||
    icon.item_type === 'website' ||
    icon.item_type === 'special' ||
    !/^(?:\\\\\?\\)?[a-z]:[\\/].+/i.test(icon.shell_path || icon.path)
  const dragOutEnabled = useIconDragOutEnabled()

  // 菜单打开时读取文件操作设置，刷新删除文案。
  const [displayed, setDisplayed] = useState<DeletePolicy | null>(null)
  const deleteSourceApplies =
    displayed &&
    (displayed[0] || (displayed[1] && icon.origin === 'new')) &&
    icon.item_type !== 'website' &&
    icon.item_type !== 'special' &&
    !!icon.path

  useEffect(() => {
    let disposed = false
    void Promise.all([getSetting('deleteIconSourceFile'), getSetting('deleteNewFileSource')])
      .then(([all, newOnly]) => {
        if (!disposed) setDisplayed([all, newOnly])
      })
      .catch(e => console.error('Failed to load file action settings:', e))
    return () => {
      disposed = true
    }
  }, [icon.origin])

  const openSystemMenu = () => {
    if (isInvalid) return
    void showShellContextMenu(icon, revealLabel)
  }

  const handleFileAction = async (action: 'copy' | 'reveal') => {
    if (fileActionsDisabled) return
    try {
      await invoke('icon_file_action', { id: icon.id, action })
      if (action === 'copy') toast.success(translate('已复制'))
    } catch (error) {
      if (error === 'clipboard_busy') toast.error(translate('剪贴板正忙，请稍后重试。'))
      else if (error === 'unavailable') toast.error(translate('图标对应的文件或文件夹不可用。'))
      else toast.error(translate(action === 'copy' ? '复制文件失败。' : '打开图标所在位置失败。'))
    }
  }

  const handleDelete = () => {
    if (!displayed) return
    void requestManualDeletion({ icon, displayed }, message => toast.error(message))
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
    <>
      <MenuItem className="gap-2 px-2.5 py-2" onSelect={handleOpen} disabled={isInvalid}>
        <Play className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate(isInvalid ? '目标不可用' : '打开')}</span>
      </MenuItem>
      <MenuItem
        className="gap-2 px-2.5 py-2"
        onSelect={() => void handleFileAction('reveal')}
        disabled={fileActionsDisabled}
      >
        <FolderOpen className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{revealLabel ?? translate('打开图标所在位置')}</span>
      </MenuItem>
      <MenuItem
        className="gap-2 px-2.5 py-2"
        onSelect={() => void handleFileAction('copy')}
        disabled={fileActionsDisabled}
      >
        <Copy className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate('复制')}</span>
      </MenuItem>
      <MenuItem className="gap-2 px-2.5 py-2" onSelect={() => askAssistant('icon', icon.id)}>
        {translate('AI 助手')}
      </MenuItem>
      <MenuItem className="gap-2 px-2.5 py-2" onSelect={() => requestIconEdit(icon)}>
        <Pencil className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate('编辑图标信息')}</span>
      </MenuItem>
      {resize ? <GridItemSizeMenu label={translate('图标大小')} {...resize} /> : null}
      {dragOutEnabled && icon.drag_out_kind ? (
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
        disabled={deleteSourceApplies === null}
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
          {translate(iconContextMenuMode === 'custom' ? 'Shift/Ctrl/Alt + 右键' : '右键')}
        </MenuShortcut>
      </MenuItem>
    </>
  )
}
