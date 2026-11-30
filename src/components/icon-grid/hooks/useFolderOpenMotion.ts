import { useState, type SetStateAction } from 'react'

interface FolderOpenMotionState {
  openFolderId: string | null
  activeFolderSharedLayoutIds: ReadonlySet<string>
}

/** Keep return destinations registered until all overlapping exits finish. */
export function useFolderOpenMotion() {
  const [state, setState] = useState<FolderOpenMotionState>(() => ({
    openFolderId: null,
    activeFolderSharedLayoutIds: new Set(),
  }))
  const setOpenFolderId = (action: SetStateAction<string | null>) => {
    setState(current => {
      const openFolderId = typeof action === 'function' ? action(current.openFolderId) : action
      if (openFolderId === current.openFolderId) return current
      const activeFolderSharedLayoutIds = new Set(current.activeFolderSharedLayoutIds)
      if (openFolderId) activeFolderSharedLayoutIds.add(openFolderId)
      return { openFolderId, activeFolderSharedLayoutIds }
    })
  }
  const closeFolderWithAnimation = () => setOpenFolderId(null)
  const closeFolderImmediately = () => {
    setState({ openFolderId: null, activeFolderSharedLayoutIds: new Set() })
  }
  const releaseExitedFolders = () => {
    setState(current => ({
      ...current,
      activeFolderSharedLayoutIds: new Set(current.openFolderId ? [current.openFolderId] : []),
    }))
  }
  return {
    ...state,
    setOpenFolderId,
    closeFolderWithAnimation,
    closeFolderImmediately,
    releaseExitedFolders,
  }
}
