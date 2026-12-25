import { hiddenIcons } from '@/lib/hiddenIcons'
import { checkLibrary, type ManagerApproval } from './iconManagerApproval'
import { translate } from '@/lib/i18n'
import { useToast } from '@/components/ui/toast'
import type { IconManagerItem, IconMutationTarget } from '@/types'

interface UseIconManagerBulkActionsOptions {
  approval: ManagerApproval
  allIcons: IconManagerItem[]
  libraryVersion: string | null
  access?: string
  filteredIcons: IconManagerItem[]
  selectedIconIdSet: Set<string>
  busy: boolean
  setMutating: (value: boolean) => void
  refreshIconManagerList: () => Promise<void>
  notifyMainWindow: () => Promise<void>
}

/** 图标库批量隐藏/显示/删除：目标取自当前筛选下勾选的项，隐藏/显示支持整体撤销。 */
export function useIconManagerBulkActions({
  approval,
  allIcons,
  libraryVersion,
  access,
  filteredIcons,
  selectedIconIdSet,
  busy,
  setMutating,
  refreshIconManagerList,
  notifyMainWindow,
}: UseIconManagerBulkActionsOptions) {
  const toast = useToast()

  const undoBulkVisibilityMutation = async (
    type: 'hide' | 'unhide',
    prior: IconMutationTarget[]
  ) => {
    if (prior.length === 0) return
    setMutating(true)
    try {
      const undone = await hiddenIcons.mutate(type === 'hide' ? 'unhide' : 'hide', prior)
      if (undone === null) return
      await refreshIconManagerList()
      await notifyMainWindow()
      toast.success(translate('操作已撤销。'), {
        key: 'icon-library-action',
        title: translate('图标库'),
      })
    } catch (error) {
      console.error('Failed to undo bulk icon visibility change:', error)
      toast.error(translate('撤销失败，请刷新图标库后重试。'), {
        key: 'icon-library-action',
        title: translate('图标库'),
      })
    } finally {
      setMutating(false)
    }
  }

  const handleBulkMutation = async (type: 'hide' | 'unhide' | 'delete') => {
    if (busy || (type === 'unhide' && !access) || (type === 'hide' && access)) return
    const targets: IconMutationTarget[] = filteredIcons
      .filter(icon => selectedIconIdSet.has(icon.id))
      .map(icon => ({ id: icon.id }))
    if (targets.length === 0) return

    if (type === 'delete') {
      return approval.run({
        access,
        message: translate(
          '确定将选中的 {count} 项移出图标库吗？不会删除原始程序、文件或文件夹。',
          { count: targets.length }
        ),
        read: () => checkLibrary(access, allIcons, libraryVersion),
        commit: () => perform(type, targets),
      })
    }
    return perform(type, targets)
  }

  const perform = async (type: 'hide' | 'unhide' | 'delete', targets: IconMutationTarget[]) => {
    setMutating(true)
    try {
      const affected = await hiddenIcons.mutate(type, targets, access)
      if (affected === null) return
      const actionLabel = type === 'unhide' ? '显示' : type === 'delete' ? '删除' : '隐藏'
      const visibilityUndo = type === 'delete' ? null : type
      await refreshIconManagerList()
      await notifyMainWindow()
      toast.success(
        translate('{action}完成，影响 {count} 项。', {
          action: translate(actionLabel),
          count: affected,
        }),
        {
          key: 'icon-library-action',
          title: translate('图标库'),
          duration: visibilityUndo ? 8000 : undefined,
          action: visibilityUndo
            ? {
                label: translate('撤销'),
                onClick: () => void undoBulkVisibilityMutation(visibilityUndo, targets),
              }
            : undefined,
        }
      )
    } catch (e) {
      if (!access) console.error('Failed to bulk update icon library items:', e)
      toast.error(translate('操作失败，请稍后重试。'), {
        key: 'icon-library-action',
        title: translate('图标库'),
      })
    } finally {
      setMutating(false)
    }
  }

  return { handleBulkMutation }
}
