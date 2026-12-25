import { useCallback, useEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { PersistedLayout } from '../icon-grid/model'
import { translate } from '@/lib/i18n'
import { useToast } from '@/components/ui/toast'
import {
  deleteLayoutVersion,
  formatLayoutVersionTime,
  type LayoutVersionDetail,
  renameLayoutVersion,
  saveLayoutVersion,
  setLayoutHistoryPaused,
  type LayoutVersionMeta,
} from './layoutLibrary'

import { assertCurrent, impactText, readVersion, saveNamed } from './versions'
import { libraryText as t } from './messages'
export type LayoutNameDialogState =
  | { mode: 'create' }
  | { mode: 'rename'; version: LayoutVersionMeta; initialName: string }

interface UseLayoutLibraryControllerOptions {
  currentGeometryKey: string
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
  const selected = useRef<{
    detail: LayoutVersionDetail
    layout: PersistedLayout
    geometry: string
  } | null>(null)
  const editedLayout = useRef<PersistedLayout | null>(null)
  const generation = useRef(0)
  const applying = useRef(false)
  const editPreview = useCallback(
    (layout: PersistedLayout) => {
      if (selected.current?.detail.id === previewId && !applying.current)
        editedLayout.current = layout
    },
    [previewId]
  )
  const clearPreview = useCallback(() => {
    generation.current++
    setPreviewId(null)
    setPreviewLayout(undefined)
    selected.current = null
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

  const openLibrary = useCallback(async () => {
    if (applying.current) return
    onBeforeOpen()
    clearPreview()
    const token = generation.current
    try {
      const { readLayoutPayload, parsePersistedLayoutStrict } =
        await import('@/components/icon-grid/services/layoutStore')
      const raw = await readLayoutPayload(gridViewMode)
      if (generation.current !== token) return
      if (raw !== null) parsePersistedLayoutStrict(raw, gridViewMode)
      baselineRef.current = raw
      setLayoutHistoryPaused(true)
      setIsOpen(true)
    } catch (error) {
      reportError(translate('加载布局失败，请重试。'), error)
    }
  }, [gridViewMode, clearPreview, onBeforeOpen, reportError])

  const previewVersion = useCallback(
    async (version: LayoutVersionMeta) => {
      if (applying.current) return
      const token = ++generation.current
      try {
        const { detail, layout } = await readVersion(gridViewMode, version)
        if (token !== generation.current) return
        selected.current = { detail, layout, geometry: currentGeometryKey }
        // Both grid implementations hydrate the catalog, migrate capacity and return the
        // measured result through editPreview. Never persist the unhydrated source.
        editedLayout.current = null
        setPreviewLayout(layout)
        setPreviewId(version.id)
      } catch (error) {
        if (token === generation.current) reportError(translate('预览布局失败'), error)
      }
    },
    [currentGeometryKey, gridViewMode, reportError]
  )

  const finish = useCallback(() => {
    baselineRef.current = null
    clearPreview()
    setIsOpen(false)
    setLayoutHistoryPaused(false)
  }, [clearPreview])

  useEffect(
    () => () => {
      // Invalidate pending reads before a different grid can reuse this controller.
      finish()
      setNameDialog(null)
    },
    [finish, gridViewMode]
  )

  const applyPreview = useCallback(async () => {
    const baseline = baselineRef.current
    const layout = editedLayout.current
    const source = selected.current
    if (!source || applying.current || document.querySelector('[data-icon-dragging="true"]')) return
    applying.current = true
    generation.current++
    try {
      const { writePersistedLayout, parsePersistedLayoutStrict, readLayoutPayload } =
        await import('@/components/icon-grid/services/layoutStore')
      assertCurrent(
        layout && source.geometry === currentGeometryKey && source.detail.scope === gridViewMode
      )
      const original = baseline ? parsePersistedLayoutStrict(baseline, gridViewMode) : null
      const impact = impactText(source.layout, original, layout)
      if (!window.confirm(`${impact}\n\n${t('应用此预览？只更新当前模式，另一模式不变。')}`)) return
      const fresh = await readVersion(gridViewMode, source.detail)
      assertCurrent(
        source.detail.payload === fresh.detail.payload &&
          (await readLayoutPayload(gridViewMode)) === baseline &&
          source === selected.current
      )
      if (baseline)
        await saveLayoutVersion({
          scope: gridViewMode,
          kind: 'auto',
          name: translate('应用前'),
          payload: baseline,
        })
      assertCurrent(source === selected.current)
      await writePersistedLayout(layout, gridViewMode, original?.revision ?? 0)
      finish()
      bumpLayoutToken()
      void fetchIcons().catch(error => console.error('Failed to refresh icons:', error))
    } catch (error) {
      reportError(translate('应用布局失败'), error)
      return
    } finally {
      applying.current = false
    }

    toast.success(translate('已应用布局。'), { key: 'layout-library', title: translate('布局') })
  }, [bumpLayoutToken, fetchIcons, finish, reportError, toast, gridViewMode, currentGeometryKey])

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
        await saveNamed(gridViewMode, name)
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
    [reportError, toast, gridViewMode]
  )

  const renameVersion = useCallback(
    async (version: LayoutVersionMeta, name: string) => {
      try {
        await renameLayoutVersion(version.id, name, version)
        if (selected.current?.detail.id === version.id) clearPreview()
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
    [reportError, toast, clearPreview]
  )

  /** 弹窗确认：按打开时的来意分流到「存新布局」或「改名」。 */
  const submitName = useCallback(
    async (name: string) => {
      if (!nameDialog) return
      if (nameDialog.mode === 'rename') await renameVersion(nameDialog.version, name)
      else await saveCurrent(name)
    },
    [nameDialog, renameVersion, saveCurrent]
  )

  const deleteVersion = useCallback(
    async (version: LayoutVersionMeta) => {
      const label = version.name?.trim() || formatLayoutVersionTime(version.createdAt)
      if (!window.confirm(translate('确定删除布局「{name}」吗？', { name: label }))) return
      try {
        await deleteLayoutVersion(version.id, version)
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
    setNameDialog({ mode: 'create' })
  }, [])

  const openRenameDialog = useCallback((version: LayoutVersionMeta) => {
    setNameDialog({ mode: 'rename', version, initialName: version.name?.trim() ?? '' })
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
