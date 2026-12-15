import { useCallback, useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { PersistedLayout } from '../icon-grid/model'
import { translate } from '@/lib/i18n'
import { useToast } from '@/components/ui/toast'
import {
  deleteLayoutVersion,
  formatLayoutVersionTime,
  getLayoutVersion,
  prepareLayoutPayloadForApply,
  renameLayoutVersion,
  saveLayoutVersion,
  setLayoutHistoryPaused,
  type LayoutVersionMeta,
} from './layoutLibrary'

/** 命名弹窗的两种来意：存新布局，或给已保存的布局改名。 */
export type LayoutNameDialogState =
  | { mode: 'create' }
  | { mode: 'rename'; id: string; initialName: string }

interface UseLayoutLibraryControllerOptions {
  currentGeometryKey: string
  /** 布局库只认分页网格，滚动模式下直接挡住入口。 */
  gridViewMode: 'paged' | 'scroll'
  fetchIcons: () => Promise<void>
  bumpLayoutToken: () => void
  /** 打开抽屉前收尾：清空选择、关掉搜索面板。 */
  onBeforeOpen: () => void
}

/**
 * 预览和拖动只更新内存草稿，确认应用时才写入当前布局。
 */
export function useLayoutLibraryController({
  currentGeometryKey,
  gridViewMode,
  fetchIcons,
  bumpLayoutToken,
  onBeforeOpen,
}: UseLayoutLibraryControllerOptions) {
  const toast = useToast()
  const [isOpen, setIsOpen] = useState(false)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [refreshToken, setRefreshToken] = useState(0)
  const [nameDialog, setNameDialog] = useState<LayoutNameDialogState | null>(null)
  const baselineRef = useRef<string | null>(null)
  const [previewLayout, setPreviewLayout] = useState<PersistedLayout>()
  const editedLayout = useRef<PersistedLayout | null>(null)
  const generation = useRef(0)
  const applying = useRef(false)
  const editPreview = useCallback((layout: PersistedLayout) => {
    editedLayout.current = layout
  }, [])
  const clearPreview = useCallback(() => {
    generation.current++
    setPreviewId(null)
    setPreviewLayout(undefined)
    editedLayout.current = null
  }, [])

  const reportError = useCallback(
    (message: string, error: unknown) => {
      console.error(message, error)
      toast.error(`${message}：${String(error)}`, {
        key: 'layout-library',
        title: translate('布局'),
      })
    },
    [toast]
  )

  const canEnter = useCallback(() => {
    if (gridViewMode !== 'paged') {
      toast.info(translate('布局库只支持分页网格。'), {
        key: 'layout-library',
        title: translate('布局'),
      })
      return false
    }
    return true
  }, [gridViewMode, toast])

  const openLibrary = useCallback(async () => {
    if (!canEnter()) return
    onBeforeOpen()
    clearPreview()
    setLayoutHistoryPaused(true)
    try {
      const { readLayoutPayload } = await import('@/components/icon-grid/services/layoutStore')
      baselineRef.current = await readLayoutPayload('paged')
    } catch (error) {
      console.error('Failed to capture the current layout:', error)
      baselineRef.current = null
    }
    setIsOpen(true)
  }, [canEnter, clearPreview, onBeforeOpen])

  const previewVersion = useCallback(
    async (version: LayoutVersionMeta) => {
      if (applying.current) return
      const token = ++generation.current
      if (version.id === previewId) return
      try {
        const detail = await getLayoutVersion(version.id)
        if (!detail) throw new Error(translate('布局已不存在'))
        const { parsePersistedLayoutStrict } =
          await import('@/components/icon-grid/services/layoutStore')
        if (token !== generation.current) return
        const layout = parsePersistedLayoutStrict(
          prepareLayoutPayloadForApply(detail.payload, currentGeometryKey),
          'paged'
        )
        editedLayout.current = layout
        setPreviewLayout(layout)
        setPreviewId(version.id)
      } catch (error) {
        if (token === generation.current) reportError(translate('预览布局失败'), error)
      }
    },
    [currentGeometryKey, previewId, reportError]
  )

  const finish = useCallback(() => {
    baselineRef.current = null
    clearPreview()
    setIsOpen(false)
    setLayoutHistoryPaused(false)
  }, [clearPreview])

  const applyPreview = useCallback(async () => {
    const baseline = baselineRef.current
    const layout = editedLayout.current
    if (!layout || applying.current || document.querySelector('[data-icon-dragging="true"]')) return
    applying.current = true
    generation.current++
    try {
      const { writePersistedLayout, parsePersistedLayoutStrict } =
        await import('@/components/icon-grid/services/layoutStore')
      const revision = baseline ? parsePersistedLayoutStrict(baseline, 'paged').revision : 0
      await writePersistedLayout(layout, 'paged', revision ?? 0)
      finish()
      bumpLayoutToken()
      void fetchIcons().catch(error => console.error('Failed to refresh icons:', error))
    } catch (error) {
      reportError(translate('应用布局失败'), error)
      return
    } finally {
      applying.current = false
    }

    // 应用前补一条快照：误点应用还能从历史里找回应用前的样子。
    if (baseline) {
      try {
        await saveLayoutVersion({ kind: 'auto', name: translate('应用前'), payload: baseline })
        setRefreshToken(current => current + 1)
      } catch (error) {
        console.error('Failed to snapshot the layout before applying:', error)
      }
    }
    toast.success(translate('已应用布局。'), { key: 'layout-library', title: translate('布局') })
  }, [bumpLayoutToken, fetchIcons, finish, reportError, toast])

  const cancelPreview = useCallback(() => {
    if (!applying.current) finish()
  }, [finish])

  // 预览期间启动台失焦（用户切走 / 窗口被隐藏）：把预览收掉。
  // 不然快照暂停会一直挂在那里，之后所有布局改动都不会进历史。
  useEffect(() => {
    if (previewId === null) return
    const window = getCurrentWindow()
    let disposed = false
    let unlisten: (() => void) | null = null
    void window
      .onFocusChanged(({ payload: focused }) => {
        if (focused || disposed) return
        void cancelPreview()
      })
      .then(fn => {
        if (disposed) {
          fn()
          return
        }
        unlisten = fn
      })
      .catch(error => {
        console.error('Failed to watch launchpad focus for the layout preview:', error)
      })
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [cancelPreview, previewId])

  const saveCurrent = useCallback(
    async (name: string) => {
      try {
        const { readLayoutPayload } = await import('@/components/icon-grid/services/layoutStore')
        const payload = await readLayoutPayload('paged')
        if (!payload) throw new Error(translate('当前布局为空'))
        await saveLayoutVersion({ kind: 'saved', name, payload })
        setRefreshToken(current => current + 1)
        setNameDialog(null)
        toast.success(translate('已保存布局「{name}」。', { name }), {
          key: 'layout-library',
          title: translate('布局'),
        })
      } catch (error) {
        reportError(translate('保存布局失败'), error)
      }
    },
    [reportError, toast]
  )

  const renameVersion = useCallback(
    async (id: string, name: string) => {
      try {
        await renameLayoutVersion(id, name)
        setRefreshToken(current => current + 1)
        setNameDialog(null)
        toast.success(translate('已重命名为「{name}」。', { name }), {
          key: 'layout-library',
          title: translate('布局'),
        })
      } catch (error) {
        reportError(translate('重命名失败'), error)
      }
    },
    [reportError, toast]
  )

  /** 弹窗确认：按打开时的来意分流到「存新布局」或「改名」。 */
  const submitName = useCallback(
    async (name: string) => {
      if (!nameDialog) return
      if (nameDialog.mode === 'rename') await renameVersion(nameDialog.id, name)
      else await saveCurrent(name)
    },
    [nameDialog, renameVersion, saveCurrent]
  )

  const deleteVersion = useCallback(
    async (version: LayoutVersionMeta) => {
      const label = version.name?.trim() || formatLayoutVersionTime(version.createdAt)
      if (!window.confirm(translate('确定删除布局「{name}」吗？', { name: label }))) return
      try {
        await deleteLayoutVersion(version.id)
        if (version.id === previewId) clearPreview()
        setRefreshToken(current => current + 1)
        toast.success(translate('已删除布局「{name}」。', { name: label }), {
          key: 'layout-library',
          title: translate('布局'),
        })
      } catch (error) {
        reportError(translate('删除布局失败'), error)
      }
    },
    [clearPreview, previewId, reportError, toast]
  )

  const openNameDialog = useCallback(() => {
    // 滚动模式的布局没法存成"分页布局"，这里直接挡掉，免得存出个对不上的东西。
    if (gridViewMode !== 'paged') {
      toast.info(translate('布局库只支持分页网格。'), {
        key: 'layout-library',
        title: translate('布局'),
      })
      return
    }
    setNameDialog({ mode: 'create' })
  }, [gridViewMode, toast])

  const openRenameDialog = useCallback((version: LayoutVersionMeta) => {
    setNameDialog({ mode: 'rename', id: version.id, initialName: version.name?.trim() ?? '' })
  }, [])

  return {
    isLayoutLibraryOpen: isOpen,
    layoutPreviewId: previewId,
    previewLayout,
    editPreview,
    layoutVersionsRefreshToken: refreshToken,
    layoutNameDialog: nameDialog,
    openLayoutLibrary: openLibrary,
    previewLayoutVersion: previewVersion,
    applyLayoutPreview: applyPreview,
    cancelLayoutPreview: cancelPreview,
    submitLayoutName: submitName,
    openLayoutNameDialog: openNameDialog,
    openLayoutRenameDialog: openRenameDialog,
    deleteLayoutVersion: deleteVersion,
    closeLayoutNameDialog: () => setNameDialog(null),
  }
}
