import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/lib/i18n'
import { pickImportedFilesDirectory } from '@/lib/importedFilesDirectory'
import { getDroppedDisplayName, needsDroppedMoveChoice, type MoveRisk } from './droppedFileMove'
import type { DroppedIconDraft } from './useLaunchpadIconImportController'

const impacts: Partial<Record<MoveRisk, string>> = {
  directory: '移动文件夹会移动其中的全部内容，依赖原路径的程序或快捷方式可能失效。',
  program: '程序、安装器或脚本可能依赖原有位置，移动后可能无法运行。',
  relatedFiles: '文件可能依赖附近的资源，移动后可能无法访问这些资源。',
}

interface DropMoveReviewFieldsProps {
  draft: DroppedIconDraft
  disabled: boolean
  onChoose: (choice: 'move' | 'keep') => void
  onRefresh: () => Promise<void>
}

export function DropMoveReviewFields({
  draft,
  disabled,
  onChoose,
  onRefresh,
}: DropMoveReviewFieldsProps) {
  const [busy, setBusy] = useState(false)
  const [directoryError, setDirectoryError] = useState('')
  const plan =
    draft.targetPath.trim() === draft.key && draft.entryKind === 'app' ? draft.movePlan : undefined
  if (!draft.selected || (!draft.importError && !plan)) return null
  const review = plan?.kind === 'review' ? plan.review : undefined
  const impact = review ? impacts[review.reason] : undefined
  const blocking = plan?.kind === 'blocked'
  const pending = needsDroppedMoveChoice(draft)

  const refresh = async (changeDirectory: boolean) => {
    setBusy(true)
    setDirectoryError('')
    try {
      if (!changeDirectory || (await pickImportedFilesDirectory()) !== null) await onRefresh()
    } catch (error) {
      setDirectoryError(String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <fieldset
      className="min-w-0 space-y-2 rounded-lg border border-border p-3 text-xs"
      disabled={disabled || busy}
    >
      <legend className="max-w-full truncate px-1 font-medium">
        {getDroppedDisplayName(draft)}
      </legend>
      <p className="break-all">
        {translate('源位置：{path}', { path: review?.sourcePath || draft.targetPath })}
      </p>
      {review ? (
        <p className="break-all">{translate('移动到：{path}', { path: review.targetPath })}</p>
      ) : null}
      {impact ? <p className="text-muted-foreground">{translate(impact)}</p> : null}
      {blocking ? (
        <p role="alert" className="break-words text-destructive">
          {translate(plan.error)}
        </p>
      ) : null}
      {draft.importError ? (
        <p role="alert" className="break-words text-destructive">
          {translate(draft.importError)}
        </p>
      ) : null}
      {directoryError ? (
        <p role="alert" className="break-words text-destructive">
          {directoryError}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {review && (pending || review.requiresConfirmation || draft.importError) ? (
          <Button
            type="button"
            size="sm"
            variant={!pending && plan?.choice === 'move' ? 'default' : 'outline'}
            aria-pressed={plan?.choice === 'move'}
            onClick={() => onChoose('move')}
          >
            {translate('移动源文件')}
          </Button>
        ) : null}
        {plan ? (
          <Button
            type="button"
            size="sm"
            variant={plan.choice === 'keep' ? 'default' : 'outline'}
            aria-pressed={plan.choice === 'keep'}
            onClick={() => onChoose('keep')}
          >
            {translate('保留源文件并导入')}
          </Button>
        ) : null}
        {blocking || (plan && draft.importError) ? (
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => void refresh(true)}>
              {translate('更改导入目录')}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => void refresh(false)}>
              {translate('重新检查位置')}
            </Button>
          </>
        ) : null}
      </div>
    </fieldset>
  )
}
