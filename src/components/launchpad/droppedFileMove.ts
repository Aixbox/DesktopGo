import { invoke } from '@tauri-apps/api/core'
import type { AddIconDialogDraft } from '../icons/addIconDialogState'

export type MoveRisk = 'directory' | 'program' | 'standalone' | 'relatedFiles'

type MoveReview = {
  sourcePath: string
  targetPath: string
  requiresConfirmation: boolean
  reason: MoveRisk
  allowed: boolean
}

export type DropMovePlan =
  | { kind: 'review'; review: MoveReview; choice: 'pending' | 'move' | 'keep' }
  | { kind: 'blocked'; sourcePath: string; error: string; choice: 'pending' | 'keep' }

export async function reviewDroppedFile(sourcePath: string): Promise<DropMovePlan | undefined> {
  try {
    const review = await invoke<MoveReview>('review_dropped_file_move', { path: sourcePath })
    if (!review.allowed) return undefined
    return { kind: 'review', review, choice: review.requiresConfirmation ? 'pending' : 'move' }
  } catch (error) {
    return { kind: 'blocked', sourcePath, error: String(error), choice: 'pending' }
  }
}

function selectedMoveReview(
  draft: Pick<AddIconDialogDraft, 'entryKind' | 'targetPath'>,
  droppedPath: string,
  plan?: DropMovePlan
) {
  return draft.entryKind === 'app' &&
    draft.targetPath.trim() === droppedPath &&
    plan?.kind === 'review' &&
    plan.choice === 'move'
    ? plan.review
    : undefined
}

export function getDroppedMoveDestination(
  draft: AddIconDialogDraft & { key: string; movePlan?: DropMovePlan }
) {
  return selectedMoveReview(draft, draft.key, draft.movePlan)?.targetPath
}

export function buildDroppedCreateInput(
  draft: AddIconDialogDraft,
  droppedPath: string,
  plan?: DropMovePlan
) {
  const review = selectedMoveReview(draft, droppedPath, plan)
  if (!review) return draft
  return {
    ...draft,
    moveSourceFile: true,
    sourceMoveConfirmed: review.requiresConfirmation,
    sourceMoveDestination: review.targetPath,
  }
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
