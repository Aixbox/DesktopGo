import { type ReactElement, type MouseEvent as ReactMouseEvent } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { Copy, FolderOpen, FolderCog, Play } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { shouldOpenCustomIconContextMenu } from '@/lib/iconContextMenu'
import type { SearchHit } from '@/lib/search/types'
import { useIconStore } from '@/stores/iconStore'
import { useToast } from '@/components/ui/toast'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'

interface FileResultContextMenuProps {
  item: SearchHit
  children: ReactElement
  onOpen: () => void
}

function openSystemMenu(path: string) {
  void invoke('show_shell_context_menu', { path, revealLabel: translate('打开所在文件夹') }).catch(
    error => console.error('显示 Windows Shell 右键菜单失败：', error)
  )
}

// File hits in both launchpad sections share a menu, without icon-library actions.
export function FileResultContextMenu({ item, children, onOpen }: FileResultContextMenuProps) {
  const handleContextMenuCapture = (event: ReactMouseEvent<HTMLElement>) => {
    const { iconContextMenuMode } = useIconStore.getState()
    if (shouldOpenCustomIconContextMenu(iconContextMenuMode, event)) return
    event.preventDefault()
    event.stopPropagation()
    openSystemMenu(item.path)
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        onContextMenuCapture={handleContextMenuCapture}
        onContextMenu={event => event.stopPropagation()}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent data-search-floating-menu="true" className="w-80 p-1 shadow-xl">
        <FileResultActions item={item} onOpen={onOpen} />
      </ContextMenuContent>
    </ContextMenu>
  )
}

// Keep subscriptions and action elements out of the virtual list until a menu opens.
function FileResultActions({ item, onOpen }: Pick<FileResultContextMenuProps, 'item' | 'onOpen'>) {
  const { path, parent } = item
  const { iconContextMenuMode } = useIconStore()
  const toast = useToast()
  return (
    <>
      <ContextMenuItem className="gap-2 px-2.5 py-2" onSelect={onOpen}>
        <Play className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate('打开')}</span>
      </ContextMenuItem>
      <ContextMenuItem
        className="gap-2 px-2.5 py-2"
        disabled={!parent}
        onSelect={() => {
          if (parent)
            void revealItemInDir(path).catch(() => toast.error(translate('打开所在文件夹失败')))
        }}
      >
        <FolderOpen className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate('打开所在文件夹')}</span>
      </ContextMenuItem>
      <ContextMenuItem
        className="gap-2 px-2.5 py-2"
        onSelect={() => {
          void navigator.clipboard?.writeText(path).catch(error => {
            console.error('复制路径失败：', error)
          })
        }}
      >
        <Copy className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate('复制路径')}</span>
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        className="gap-2 px-2.5 py-2"
        onSelect={() => {
          window.setTimeout(() => openSystemMenu(path), 0)
        }}
      >
        <FolderCog className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
        <span>{translate('Windows 原生菜单')}</span>
        <ContextMenuShortcut className="shrink-0 whitespace-nowrap tracking-normal">
          {translate(iconContextMenuMode === 'custom' ? 'Shift/Ctrl/Alt + 右键' : '右键')}
        </ContextMenuShortcut>
      </ContextMenuItem>
    </>
  )
}
