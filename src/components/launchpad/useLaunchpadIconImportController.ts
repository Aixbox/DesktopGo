import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { getSetting } from '@/lib/settingsStore'
import { translate } from '@/lib/i18n'
import { deriveIconEntryName } from '@/lib/iconManager'
import { useToast } from '@/components/ui/toast'
import { buildIconSelectionKey, useIconStore } from '@/stores/iconStore'
import type { DesktopIcon } from '@/types'
import { getIconEditTarget, type AddIconDialogDraft } from '../icons/addIconDialogState'
import {
  buildDroppedCreateInput,
  chooseDroppedFileMove,
  failedDroppedMove,
  getDroppedAutomaticName,
  getDroppedMoveConflict,
  getDroppedMoveDestination,
  needsDroppedMoveChoice,
  needsDroppedMoveResolution,
  refreshDroppedFile,
  reviewDroppedFile,
  submitSingleDroppedEntry,
  validateDroppedMoveName,
  type DropMovePlan,
  type ImportDroppedPathsResult,
} from './droppedFileMove'

const NATIVE_FILE_DRAG_EVENT = 'desktopgo://native-file-drag'

type NativeFileDragPayload = {
  eventType: 'enter' | 'leave' | 'drop'
  items?: NativeFileDragItem[]
  paths?: string[]
}

type NativeFileDragItem = {
  path: string
  displayName?: string
}

export type DroppedIconDraft = AddIconDialogDraft & {
  key: string
  selected: boolean
  preview: string
  previewLoading: boolean
  movePlan?: DropMovePlan
  importError?: string
}

export interface LaunchpadImportPlacementRequest {
  token: number
  iconKeys: string[]
  targetGroupId?: string
}

interface UseLaunchpadIconImportControllerParams {
  dropEnabled: boolean
  icons: DesktopIcon[]
  fetchIcons: () => Promise<void>
  customNames: Record<string, string>
  clearCustomName: (path: string) => void
  editRequestedIcon: DesktopIcon | null
  clearIconEditRequest: () => void
}

export function useLaunchpadIconImportController({
  dropEnabled,
  icons,
  fetchIcons,
  customNames,
  clearCustomName,
  editRequestedIcon,
  clearIconEditRequest,
}: UseLaunchpadIconImportControllerParams) {
  const toast = useToast()
  const [isExternalDragActive, setIsExternalDragActive] = useState(false)
  const [isImportingDrop, setIsImportingDrop] = useState(false)
  const [pendingDropDrafts, setPendingDropDrafts] = useState<DroppedIconDraft[]>([])
  const [singleDrop, setSingleDrop] = useState<DroppedIconDraft | null>(null)
  const [editingDropIndex, setEditingDropIndex] = useState<number | null>(null)
  const [editingIcon, setEditingIcon] = useState<DesktopIcon | null>(null)
  const [addIconInitialDraft, setAddIconInitialDraft] = useState<AddIconDialogDraft | null>(null)
  const [addIconDialogOpen, setAddIconDialogOpen] = useState(false)
  const [importPlacementRequest, setImportPlacementRequest] =
    useState<LaunchpadImportPlacementRequest | null>(null)
  const importPlacementTokenRef = useRef(0)
  const dropPreviewRequestRef = useRef(0)
  const pendingAddIconKeySetRef = useRef<Set<string>>(new Set())
  const pendingAddTargetGroupIdRef = useRef<string | undefined>(undefined)
  const iconEditSourceRequestRef = useRef(0)

  const requestImportPlacement = useCallback((iconKeys: string[], targetGroupId?: string) => {
    if (iconKeys.length === 0) return
    importPlacementTokenRef.current += 1
    setImportPlacementRequest({
      token: importPlacementTokenRef.current,
      iconKeys,
      targetGroupId,
    })
  }, [])

  const prepareIconImport = useCallback(
    (targetGroupId?: string) => {
      pendingAddIconKeySetRef.current = new Set(icons.map(buildIconSelectionKey))
      pendingAddTargetGroupIdRef.current = targetGroupId
    },
    [icons]
  )

  const handleAddIcons = useCallback(
    (targetGroupId?: string) => {
      prepareIconImport(targetGroupId)
      setAddIconInitialDraft(null)
      setSingleDrop(null)
      setEditingDropIndex(null)
      setEditingIcon(null)
      setAddIconDialogOpen(true)
    },
    [prepareIconImport]
  )

  useEffect(() => {
    if (!editRequestedIcon) return
    iconEditSourceRequestRef.current += 1
    const requestId = iconEditSourceRequestRef.current
    const iconSource =
      editRequestedIcon.icon_source ?? (editRequestedIcon.custom_icon_path ? 'custom' : 'target')

    void invoke<string>('get_icon_edit_source', { id: editRequestedIcon.id })
      .catch(() => '')
      .then(canonicalSource => {
        if (iconEditSourceRequestRef.current !== requestId) return
        // Display URLs are not editable data. Never persist a thumbnail as the original.
        const original =
          canonicalSource ||
          (editRequestedIcon.icon_base64.startsWith('data:image/')
            ? editRequestedIcon.icon_base64
            : '')
        const isWebsiteTarget = editRequestedIcon.item_type === 'website' && iconSource === 'target'
        setAddIconInitialDraft({
          entryKind: editRequestedIcon.item_type === 'website' ? 'website' : 'app',
          displayName: customNames[editRequestedIcon.path] ?? editRequestedIcon.name,
          targetPath: getIconEditTarget(editRequestedIcon),
          launchArguments: editRequestedIcon.launch_arguments ?? '',
          workingDirectory: editRequestedIcon.working_directory ?? '',
          customIconPath: editRequestedIcon.custom_icon_path ?? '',
          websiteIconBase64: isWebsiteTarget ? original : '',
          generatedIconBase64: isWebsiteTarget ? '' : canonicalSource,
          currentIconBase64: original,
          iconSource,
          iconColor: editRequestedIcon.icon_color ?? 'none',
          iconText: editRequestedIcon.icon_text ?? '',
          iconTextColor: editRequestedIcon.icon_text_color || undefined,
        })
        setSingleDrop(null)
        setEditingDropIndex(null)
        setEditingIcon(editRequestedIcon)
        setAddIconDialogOpen(true)
        clearIconEditRequest()
      })

    return () => {
      if (iconEditSourceRequestRef.current === requestId) iconEditSourceRequestRef.current += 1
    }
  }, [clearIconEditRequest, customNames, editRequestedIcon])

  const refreshAndPlace = useCallback(
    async (previousKeys: Set<string>, targetGroupId?: string) => {
      await fetchIcons()
      const state = useIconStore.getState()
      const newKeys = state.icons.map(buildIconSelectionKey).filter(key => !previousKeys.has(key))
      requestImportPlacement(newKeys, targetGroupId)
      return !state.error
    },
    [fetchIcons, requestImportPlacement]
  )

  const handleIconCreated = useCallback(async () => {
    setIsImportingDrop(true)
    try {
      await refreshAndPlace(pendingAddIconKeySetRef.current, pendingAddTargetGroupIdRef.current)
    } finally {
      pendingAddTargetGroupIdRef.current = undefined
      setIsImportingDrop(false)
    }
  }, [refreshAndPlace])

  const handlePasteFiles = useCallback(async () => {
    if (isImportingDrop || addIconDialogOpen || pendingDropDrafts.length > 0) return
    setIsImportingDrop(true)
    const options = { key: 'launchpad-paste', title: translate('粘贴') }
    try {
      const previousKeys = new Set(icons.map(buildIconSelectionKey))
      const result = await invoke<ImportDroppedPathsResult>('paste_icon_files')
      if (result.imported_count > 0) {
        if (!(await refreshAndPlace(previousKeys))) {
          toast.error(translate('已导入，但启动台刷新失败，请重新打开启动台。'), options)
          return
        }
      } else if (!result.invalid_count && !result.duplicate_count) {
        toast.info(translate('剪贴板中没有可粘贴的文件或文件夹。'), options)
        return
      }
      const message = importSummary(result)
      if (result.invalid_count > 0) toast.error(message, options)
      else if (result.imported_count > 0) toast.success(message, options)
      else toast.info(message, options)
    } catch (error) {
      const message =
        error === 'clipboard_busy' ? '剪贴板正忙，请稍后重试。' : '粘贴失败，请检查文件后重试。'
      toast.error(translate(message), options)
    } finally {
      setIsImportingDrop(false)
    }
  }, [addIconDialogOpen, icons, isImportingDrop, pendingDropDrafts.length, refreshAndPlace, toast])

  /** 右键「新建」：在桌面创建真实文件/文件夹，并作为新图标接入当前布局。 */
  const handleCreateNewFile = useCallback(
    async (kind: string) => {
      if (isImportingDrop) return
      setIsImportingDrop(true)
      try {
        pendingAddIconKeySetRef.current = new Set(icons.map(buildIconSelectionKey))
        const created = await invoke<{ name: string; path: string }>('create_new_file', { kind })
        await invoke('create_icon_entry', {
          input: {
            displayName: created.name,
            targetPath: created.path,
            iconSource: 'target',
            origin: 'new',
          },
        })
        await fetchIcons()
        const nextIcons = useIconStore.getState().icons
        const newIconKeys = nextIcons
          .map(buildIconSelectionKey)
          .filter(key => !pendingAddIconKeySetRef.current.has(key))
        requestImportPlacement(newIconKeys)
      } catch (error) {
        toast.error(translate('新建文件失败：{error}', { error: String(error) }), {
          key: 'launchpad-create-new-file',
          title: translate('新建'),
        })
      } finally {
        pendingAddTargetGroupIdRef.current = undefined
        setIsImportingDrop(false)
      }
    },
    [fetchIcons, icons, isImportingDrop, requestImportPlacement, toast]
  )

  const prepareDroppedPaths = useCallback(
    async (items: NativeFileDragItem[]) => {
      const uniqueItems = Array.from(
        new Map(
          items
            .map(item => ({
              ...item,
              path: item.path.trim(),
              displayName: item.displayName?.trim(),
            }))
            .filter(item => item.path)
            .map(item => [item.path, item])
        ).values()
      )
      if (uniqueItems.length === 0) return
      const requestId = ++dropPreviewRequestRef.current
      setPendingDropDrafts([])
      const drafts = uniqueItems.map<DroppedIconDraft>(item => ({
        key: item.path,
        selected: true,
        entryKind: 'app',
        displayName:
          isSpecialShellPath(item.path) && item.displayName
            ? item.displayName
            : deriveIconEntryName(item.path),
        displayNameCustomized: Boolean(isSpecialShellPath(item.path) && item.displayName),
        targetPath: item.path,
        launchArguments: '',
        workingDirectory: '',
        customIconPath: '',
        preview: '',
        previewLoading: true,
      }))
      const moveEnabled = await getSetting('moveDroppedFiles').catch(() => false)
      const reviewedDrafts = moveEnabled
        ? await Promise.all(
            drafts.map(async draft => ({ ...draft, movePlan: await reviewDroppedFile(draft.key) }))
          )
        : drafts
      if (dropPreviewRequestRef.current !== requestId) return
      const draft = reviewedDrafts[0]
      if (reviewedDrafts.length === 1 && !needsDroppedMoveChoice(draft)) {
        pendingAddIconKeySetRef.current = new Set(icons.map(buildIconSelectionKey))
        pendingAddTargetGroupIdRef.current = undefined
        setSingleDrop(draft)
        setAddIconInitialDraft(draft)
        setEditingIcon(null)
        setEditingDropIndex(null)
        setAddIconDialogOpen(true)
        return
      }
      setPendingDropDrafts(reviewedDrafts)
      void Promise.all(
        reviewedDrafts.map(async draft => {
          try {
            const preview = await invoke<string>('get_drag_preview_icon', {
              path: draft.targetPath,
              iconSize: 48,
            })
            return { key: draft.key, preview }
          } catch {
            return { key: draft.key, preview: '' }
          }
        })
      ).then(results => {
        if (dropPreviewRequestRef.current !== requestId) return
        const previewByKey = new Map(results.map(result => [result.key, result.preview]))
        setPendingDropDrafts(current =>
          current.map(draft => ({
            ...draft,
            preview: previewByKey.get(draft.key) ?? '',
            previewLoading: false,
          }))
        )
      })
    },
    [icons]
  )

  const handleCreateDroppedEntry = useCallback(
    async (draft: AddIconDialogDraft) => {
      if (!singleDrop) throw new Error('Missing dropped item')
      const outcome = await submitSingleDroppedEntry(draft, singleDrop)
      if (outcome.kind === 'created') return outcome.result
      if (outcome.kind === 'rename') {
        setSingleDrop(current =>
          current === singleDrop ? { ...current, movePlan: outcome.movePlan } : current
        )
        return null
      }
      setSingleDrop(null)
      setAddIconDialogOpen(false)
      setPendingDropDrafts([
        {
          ...singleDrop,
          ...draft,
          movePlan: outcome.movePlan,
          previewLoading: false,
          importError: String(outcome.error),
        },
      ])
      throw outcome.error
    },
    [singleDrop]
  )

  const refreshDroppedMove = useCallback(
    async (key: string) => {
      const previous = pendingDropDrafts.find(draft => draft.key === key)
      if (!previous) return
      const movePlan = await refreshDroppedFile(key, previous.movePlan)
      setPendingDropDrafts(current =>
        current.map(draft =>
          draft.key === key && draft.movePlan === previous.movePlan ? { ...draft, movePlan } : draft
        )
      )
    },
    [pendingDropDrafts]
  )

  const chooseDropMove = useCallback((key: string, choice: 'move' | 'keep') => {
    setPendingDropDrafts(current =>
      current.map(draft =>
        draft.key === key && draft.movePlan
          ? { ...draft, movePlan: chooseDroppedFileMove(draft.movePlan, choice) }
          : draft
      )
    )
  }, [])

  const handleEditDroppedDraft = useCallback(
    (index: number) => {
      const draft = pendingDropDrafts[index]
      if (!draft) return
      setAddIconInitialDraft({ ...draft, currentIconBase64: draft.preview })
      setEditingDropIndex(index)
      setAddIconDialogOpen(true)
    },
    [pendingDropDrafts]
  )

  const handleSaveDroppedDraft = useCallback(
    async (draft: AddIconDialogDraft) => {
      if (editingDropIndex === null) return
      const previewPath = draft.customIconPath || draft.targetPath
      const preview =
        draft.generatedIconBase64 ||
        (await invoke<string>('get_drag_preview_icon', {
          path: previewPath,
          iconSize: 48,
        }).catch(() => ''))
      setPendingDropDrafts(current =>
        current.map((item, index) =>
          index === editingDropIndex
            ? { ...item, ...draft, selected: true, preview, previewLoading: false }
            : item
        )
      )
    },
    [editingDropIndex]
  )

  const handleSaveIconEdit = useCallback(
    async (draft: AddIconDialogDraft) => {
      if (!editingIcon) return
      await invoke('update_icon_entry', {
        input: {
          id: editingIcon.id,
          displayName: draft.displayName,
          targetPath: draft.targetPath,
          launchArguments: draft.launchArguments,
          workingDirectory: draft.workingDirectory,
          customIconPath: draft.customIconPath,
          websiteIconBase64: draft.websiteIconBase64 ?? '',
          generatedIconBase64: draft.generatedIconBase64 ?? '',
          iconSource: draft.iconSource ?? 'target',
          iconColor: draft.iconColor ?? 'none',
          iconText: draft.iconText ?? '',
          iconTextColor: draft.iconTextColor ?? '',
        },
      })
      clearCustomName(editingIcon.path)
      await fetchIcons()
      toast.success(translate('“{name}”已更新。', { name: draft.displayName }), {
        key: 'edit-icon-dialog-submit',
        title: translate('编辑图标信息'),
      })
    },
    [clearCustomName, editingIcon, fetchIcons, toast]
  )

  const handleAddIconDialogOpenChange = useCallback((nextOpen: boolean) => {
    setAddIconDialogOpen(nextOpen)
    if (nextOpen) return
    pendingAddTargetGroupIdRef.current = undefined
    setAddIconInitialDraft(null)
    setSingleDrop(null)
    setEditingDropIndex(null)
    setEditingIcon(null)
  }, [])

  const handleConfirmDroppedImport = useCallback(async () => {
    const selectedDrafts = pendingDropDrafts.filter(draft => draft.selected)
    if (
      selectedDrafts.length === 0 ||
      selectedDrafts.some(needsDroppedMoveResolution) ||
      isImportingDrop
    )
      return
    if (pendingDropDrafts.length === 1 && !selectedDrafts[0].importError) {
      const draft = selectedDrafts[0]
      pendingAddIconKeySetRef.current = new Set(icons.map(buildIconSelectionKey))
      pendingAddTargetGroupIdRef.current = undefined
      setPendingDropDrafts([])
      setSingleDrop(draft)
      setAddIconInitialDraft(draft)
      setEditingIcon(null)
      setEditingDropIndex(null)
      setAddIconDialogOpen(true)
      return
    }
    setIsImportingDrop(true)
    try {
      const previousIconKeySet = new Set(icons.map(buildIconSelectionKey))
      const result = { imported_count: 0, duplicate_count: 0, invalid_count: 0 }
      const failed = new Map<string, { importError: string; movePlan?: DropMovePlan }>()
      for (const draft of selectedDrafts) {
        const input = buildDroppedCreateInput(draft, draft.key, draft.movePlan)
        const moving = 'moveSourceFile' in input
        try {
          const itemResult = await invoke<ImportDroppedPathsResult>('create_icon_entry', { input })
          result.imported_count += itemResult.imported_count
          result.duplicate_count += itemResult.duplicate_count
          result.invalid_count += itemResult.invalid_count
          if (itemResult.invalid_count > 0 || (moving && itemResult.duplicate_count > 0)) {
            failed.set(draft.key, {
              importError: translate(
                itemResult.duplicate_count > 0 ? '图标库已引用此源文件，无法移动。' : '目标路径无效'
              ),
              movePlan: draft.movePlan,
            })
          }
        } catch (error) {
          failed.set(
            draft.key,
            moving
              ? await failedDroppedMove(draft.key, draft.movePlan, error)
              : { importError: String(error), movePlan: draft.movePlan }
          )
          result.invalid_count += 1
        }
      }
      setPendingDropDrafts(current =>
        current.flatMap(draft => {
          const failure = failed.get(draft.key)
          if (failure) return [{ ...draft, ...failure }]
          return draft.selected ? [] : [draft]
        })
      )
      await fetchIcons()
      if (result.imported_count > 0) {
        const nextIcons = useIconStore.getState().icons
        const importedIconKeys = nextIcons
          .map(icon => buildIconSelectionKey(icon))
          .filter(key => !previousIconKeySet.has(key))
        requestImportPlacement(importedIconKeys)
      }
      const message = importSummary(result)
      const options = {
        key: 'launchpad-import-drop',
        title: translate('启动台'),
        duration: result.imported_count > 0 ? 3600 : 3200,
      }
      if (result.imported_count > 0) toast.success(message, options)
      else toast.info(message, options)
      if (failed.size > 0) {
        toast.error(translate('部分项目未能导入，未完成的项目已保留，请检查后重试。'), {
          key: 'launchpad-import-drop-error',
          title: translate('启动台'),
          duration: 8000,
        })
      }
    } catch (error) {
      console.error('Failed to import dropped paths:', error)
      toast.error(translate('导入失败，项目已保留。请检查文件是否可访问后重试。'), {
        key: 'launchpad-import-drop',
        title: translate('启动台'),
        duration: 8000,
      })
    } finally {
      setIsImportingDrop(false)
    }
  }, [fetchIcons, icons, isImportingDrop, pendingDropDrafts, requestImportPlacement, toast])

  useEffect(() => {
    if (!dropEnabled) return
    let disposed = false
    let unlisten: (() => void) | null = null
    let unlistenNative: (() => void) | null = null
    const handleFileDrag = (
      type: 'enter' | 'over' | 'leave' | 'drop',
      items: NativeFileDragItem[] = []
    ) => {
      if (type === 'enter' || type === 'over') {
        setIsExternalDragActive(true)
        return
      }
      if (type === 'leave') {
        if (!isImportingDrop) setIsExternalDragActive(false)
        return
      }
      setIsExternalDragActive(false)
      if (!isImportingDrop && !addIconDialogOpen && pendingDropDrafts.length === 0) {
        void prepareDroppedPaths(items)
      }
    }
    void getCurrentWindow()
      .onDragDropEvent(event => {
        const payload = event.payload
        handleFileDrag(
          payload.type,
          payload.type === 'drop' ? payload.paths.map(path => ({ path })) : []
        )
      })
      .then(fn => {
        if (disposed) fn()
        else unlisten = fn
      })
    void listen<NativeFileDragPayload>(NATIVE_FILE_DRAG_EVENT, event => {
      const items = event.payload.items?.length
        ? event.payload.items
        : (event.payload.paths ?? []).map(path => ({ path }))
      handleFileDrag(event.payload.eventType, items)
    }).then(fn => {
      if (disposed) fn()
      else unlistenNative = fn
    })
    return () => {
      disposed = true
      unlisten?.()
      unlistenNative?.()
    }
  }, [
    dropEnabled,
    addIconDialogOpen,
    isImportingDrop,
    pendingDropDrafts.length,
    prepareDroppedPaths,
  ])

  const dialogDrop =
    singleDrop ?? (editingDropIndex === null ? null : pendingDropDrafts[editingDropIndex])
  const conflictDraft =
    singleDrop ??
    (editingDropIndex === null
      ? pendingDropDrafts.find(draft => getDroppedMoveConflict(draft))
      : undefined)
  const conflict = conflictDraft && getDroppedMoveConflict(conflictDraft)
  const renameConflict =
    conflictDraft && conflict
      ? {
          conflict,
          cancel: () => {
            if (singleDrop) handleAddIconDialogOpenChange(false)
            else
              setPendingDropDrafts(current =>
                current.map(draft =>
                  draft.key === conflictDraft.key &&
                  draft.movePlan === conflictDraft.movePlan &&
                  draft.movePlan?.kind === 'review'
                    ? {
                        ...draft,
                        selected: false,
                        movePlan: { ...draft.movePlan, choice: 'pending' },
                      }
                    : draft
                )
              )
          },
          confirm: async (fileName: string) => {
            const review = await validateDroppedMoveName(conflictDraft.key, conflict, fileName)
            if (review.conflictingName) return review
            const movePlan: DropMovePlan = {
              kind: 'review',
              review,
              choice: 'move',
            }
            const updateDraft = (draft: DroppedIconDraft) =>
              draft.key === conflictDraft.key && draft.movePlan === conflictDraft.movePlan
                ? {
                    ...draft,
                    movePlan,
                    importError: undefined,
                  }
                : draft
            if (singleDrop) setSingleDrop(current => current && updateDraft(current))
            else setPendingDropDrafts(current => current.map(updateDraft))
            return review
          },
        }
      : undefined
  return {
    addIconDialogOpen,
    addIconInitialDraft,
    plannedTargetPath: dialogDrop ? getDroppedMoveDestination(dialogDrop) : undefined,
    droppedAutomaticName: dialogDrop ? getDroppedAutomaticName(dialogDrop) : undefined,
    renameConflict,
    renameWithinAddDialog: Boolean(singleDrop),
    chooseDropMove,
    createDroppedEntry: singleDrop ? handleCreateDroppedEntry : undefined,
    refreshDroppedMove,
    dismissPendingDrop: () => setPendingDropDrafts([]),
    editingDropIndex,
    editingIcon,
    handleAddIconDialogOpenChange,
    handleAddIcons,
    handleConfirmDroppedImport,
    handleEditDroppedDraft,
    handleCreateNewFile,
    handlePasteFiles,
    handleIconCreated,
    handleSaveDroppedDraft,
    handleSaveIconEdit,
    importPlacementRequest,
    isExternalDragActive,
    isImportingDrop,
    pendingDropDrafts,
    prepareIconImport,
    requestImportPlacement,
    setImportPlacementRequest,
    toggleDroppedDraft: (index: number) => {
      setPendingDropDrafts(current =>
        current.map((item, itemIndex) =>
          itemIndex === index ? { ...item, selected: !item.selected } : item
        )
      )
    },
  }
}

export type LaunchpadIconImportController = ReturnType<typeof useLaunchpadIconImportController>

function importSummary(result: ImportDroppedPathsResult) {
  return translate('导入完成：新增 {imported} 项，重复 {duplicate} 项，无效 {invalid} 项。', {
    imported: result.imported_count,
    duplicate: result.duplicate_count,
    invalid: result.invalid_count,
  })
}

function isSpecialShellPath(path: string) {
  const trimmed = path.trim()
  return trimmed.startsWith('::{') && trimmed.endsWith('}')
}
