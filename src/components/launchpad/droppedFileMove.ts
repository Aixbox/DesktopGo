import { invoke } from '@tauri-apps/api/core'
import { deriveIconEntryName, getPathLeaf } from '../../lib/iconManager'
import type { AddIconDialogDraft } from '../icons/addIconDialogState'

export type MoveRisk = 'directory' | 'program' | 'standalone' | 'relatedFiles'

type MoveReview = {
  sourcePath: string
  targetPath: string
  requiresConfirmation: boolean
  reason: MoveRisk
  allowed: boolean
  conflictingName: string | null
  isDirectory: boolean
}

export type DropMovePlan =
  | { kind: 'review'; review: MoveReview; choice: 'pending' | 'move' | 'keep' }
  | { kind: 'blocked'; fileName?: string; error: string; choice: 'pending' | 'keep' }

export type ImportDroppedPathsResult = {
  imported_count: number
  duplicate_count: number
  invalid_count: number
}

export async function failedDroppedMove(
  key: string,
  previous: DropMovePlan | undefined,
  error: unknown
): Promise<{ importError: string; movePlan?: DropMovePlan }> {
  // A completed cross-volume copy occupies the destination itself. Treating it
  // as an ordinary collision would suggest moving the remainder a second time.
  if (
    error &&
    typeof error === 'object' &&
    'folderRecovery' in error &&
    typeof error.folderRecovery === 'string'
  ) {
    return {
      importError: error.folderRecovery,
      movePlan: {
        kind: 'blocked',
        choice: 'pending',
        fileName: previous?.kind === 'review' ? getPathLeaf(previous.review.targetPath) : undefined,
        error: '请核对原文件夹和目标文件夹，再重新检查位置。',
      },
    }
  }
  return { importError: String(error), movePlan: await refreshDroppedFile(key, previous) }
}

export async function submitSingleDroppedEntry(
  draft: AddIconDialogDraft,
  dropped: { key: string; movePlan?: DropMovePlan }
) {
  const { key, movePlan: previous } = dropped
  const input = buildDroppedCreateInput(draft, key, previous)
  let result: ImportDroppedPathsResult
  try {
    result = await invoke<ImportDroppedPathsResult>('create_icon_entry', { input })
  } catch (error) {
    if (!('moveSourceFile' in input)) throw error
    const { importError, movePlan: refreshed } = await failedDroppedMove(key, previous, error)
    if (previous?.kind === 'review' && refreshed?.kind === 'review') {
      const before = previous.review
      const after = refreshed.review
      if (after.conflictingName && sameReviewSourceAndRisk(before, after)) {
        return { kind: 'rename', movePlan: { ...refreshed, choice: 'move' } } as const
      }
    }
    return { kind: 'failed', movePlan: refreshed, error: importError } as const
  }
  if ('moveSourceFile' in input && result.duplicate_count > 0) {
    return {
      kind: 'failed',
      movePlan: previous,
      error: '图标库已引用此源文件，无法移动。',
    } as const
  }
  return { kind: 'created', result } as const
}

function sameReviewSourceAndRisk(before: MoveReview, after: MoveReview) {
  return (
    before.sourcePath === after.sourcePath &&
    before.isDirectory === after.isDirectory &&
    before.reason === after.reason &&
    before.requiresConfirmation === after.requiresConfirmation
  )
}

export async function reviewDroppedFile(sourcePath: string): Promise<DropMovePlan | undefined> {
  return readMovePlan(sourcePath)
}

export async function refreshDroppedFile(
  sourcePath: string,
  plan: DropMovePlan | undefined
): Promise<DropMovePlan | undefined> {
  const previousName =
    plan?.kind === 'review'
      ? (plan.review.conflictingName ?? getPathLeaf(plan.review.targetPath))
      : plan?.fileName
  return readMovePlan(sourcePath, previousName)
}

async function readMovePlan(
  sourcePath: string,
  fileName?: string
): Promise<DropMovePlan | undefined> {
  try {
    const review = await requestMoveReview(sourcePath, fileName)
    if (!review.allowed) return undefined
    return { kind: 'review', review, choice: review.requiresConfirmation ? 'pending' : 'move' }
  } catch (error) {
    return { kind: 'blocked', fileName, error: String(error), choice: 'pending' }
  }
}

function requestMoveReview(path: string, fileName?: string) {
  return invoke<MoveReview>('review_dropped_file_move', { path, fileName })
}

export async function validateDroppedMoveName(
  sourcePath: string,
  previous: MoveReview,
  fileName: string
) {
  const review = await requestMoveReview(sourcePath, fileName)
  if (!review.allowed) throw new Error('无法移动此项目。')
  if (!sameReviewSourceAndRisk(previous, review)) {
    throw new Error('移动风险已变更，请重新导入此项目。')
  }
  return review
}

function selectedMoveReview(
  draft: Pick<AddIconDialogDraft, 'entryKind' | 'targetPath'>,
  droppedPath: string,
  plan?: DropMovePlan
) {
  return draft.entryKind === 'app' &&
    draft.targetPath.trim() === droppedPath &&
    plan?.kind === 'review' &&
    plan.choice === 'move' &&
    !plan.review.conflictingName
    ? plan.review
    : undefined
}

export function getDroppedMoveDestination(
  draft: AddIconDialogDraft & { key: string; movePlan?: DropMovePlan }
) {
  return selectedMoveReview(draft, draft.key, draft.movePlan)?.targetPath
}

export function getDroppedDisplayName(
  draft: AddIconDialogDraft & { key: string; movePlan?: DropMovePlan }
) {
  return draft.displayNameCustomized ? draft.displayName : getDroppedAutomaticName(draft)
}

export function getDroppedAutomaticName(
  draft: AddIconDialogDraft & { key: string; movePlan?: DropMovePlan }
) {
  const review = selectedMoveReview(draft, draft.key, draft.movePlan)
  if (!review) return deriveIconEntryName(draft.targetPath)
  return review.isDirectory
    ? getPathLeaf(review.targetPath)
    : deriveIconEntryName(review.targetPath)
}

export function buildDroppedCreateInput(
  draft: AddIconDialogDraft,
  droppedPath: string,
  plan?: DropMovePlan
) {
  const dropped = { ...draft, key: droppedPath, movePlan: plan }
  if (needsDroppedMoveResolution(dropped)) {
    throw new Error('请先确认移动方式和文件名。')
  }
  const review = selectedMoveReview(draft, droppedPath, plan)
  if (!review) return draft
  return {
    ...draft,
    displayName: getDroppedDisplayName(dropped),
    moveSourceFile: true,
    sourceMoveConfirmed: review.requiresConfirmation,
    sourceMoveConfirmationReason: review.requiresConfirmation ? review.reason : '',
    sourceMoveDestination: review.targetPath,
  }
}

export function getDroppedMoveConflict(
  draft: AddIconDialogDraft & { key: string; movePlan?: DropMovePlan; selected?: boolean }
) {
  const plan = draft.movePlan
  return draft.selected !== false &&
    draft.entryKind === 'app' &&
    draft.targetPath.trim() === draft.key &&
    plan?.kind === 'review' &&
    plan.choice === 'move' &&
    plan.review.conflictingName
    ? plan.review
    : undefined
}

export function needsDroppedMoveResolution(
  draft: AddIconDialogDraft & { key: string; movePlan?: DropMovePlan; selected?: boolean }
) {
  return (
    draft.selected !== false &&
    (needsDroppedMoveChoice(draft) || Boolean(getDroppedMoveConflict(draft)))
  )
}

export function chooseDroppedFileMove(plan: DropMovePlan, choice: 'move' | 'keep'): DropMovePlan {
  return plan.kind === 'review' ? { ...plan, choice } : { ...plan, choice: 'keep' }
}

export function needsDroppedMoveChoice(
  draft: AddIconDialogDraft & { key: string; movePlan?: DropMovePlan }
) {
  return (
    draft.entryKind === 'app' &&
    draft.targetPath.trim() === draft.key &&
    draft.movePlan?.choice === 'pending'
  )
}
