import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { translate } from '@/lib/i18n'
import { getPathLeaf } from '@/lib/iconManager'
import type { validateDroppedMoveName } from './droppedFileMove'

interface DropMoveRenameDialogProps {
  conflictingName: string
  suggestedName: string
  onCancel: () => void
  onConfirm: (name: string) => ReturnType<typeof validateDroppedMoveName>
}

export function DropMoveRenameDialog({
  conflictingName,
  suggestedName,
  onCancel,
  onConfirm,
}: DropMoveRenameDialogProps) {
  const id = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const [name, setName] = useState(suggestedName)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const dialog = dialogRef.current
    dialog?.showModal()
    inputRef.current?.select()
    return () => dialog?.close()
  }, [])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!name.trim() || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const review = await onConfirm(name)
      if (review.conflictingName) {
        setName(getPathLeaf(review.targetPath))
        setError(translate('导入目录中已有「{name}」，请确认另一个文件名。', { name }))
      }
    } catch (reason) {
      setError(translate(reason instanceof Error ? reason.message : String(reason)))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      onCancel={event => {
        event.preventDefault()
        if (!submitting.current) onCancel()
      }}
      onKeyDown={event => event.stopPropagation()}
      className="window-portal-overlay bg-black/35 text-card-foreground open:flex"
    >
      <form
        className="m-auto w-[calc(100vw-2rem)] max-w-sm overflow-hidden rounded-card border border-border bg-card shadow-xl"
        onSubmit={submit}
      >
        <div className="space-y-1 border-b border-border/80 px-5 py-4">
          <h2 id={`${id}-title`} className="text-base font-semibold">
            {translate('重命名移入项目')}
          </h2>
          <p
            id={`${id}-description`}
            className="break-words text-xs leading-5 text-muted-foreground"
          >
            {translate('导入目录中已有「{name}」。文件将在确认导入时移动。', {
              name: conflictingName,
            })}
          </p>
        </div>
        <div className="space-y-2 px-5 py-4">
          <label htmlFor={`${id}-name`} className="text-sm font-medium">
            {translate('新文件名')}
          </label>
          <Input
            id={`${id}-name`}
            ref={inputRef}
            autoFocus
            maxLength={255}
            value={name}
            readOnly={busy}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={event => setName(event.target.value)}
          />
          {error && (
            <p id={`${id}-error`} role="alert" className="break-words text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-border/80 px-5 py-3">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
            {translate('取消')}
          </Button>
          <Button type="submit" size="sm" disabled={busy || !name.trim()}>
            {translate('确认文件名')}
          </Button>
        </div>
      </form>
    </dialog>,
    document.body
  )
}
