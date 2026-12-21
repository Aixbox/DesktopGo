import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { LockKeyhole } from 'lucide-react'
import { hiddenIcons } from '@/lib/hiddenIcons'
import { translate } from '@/lib/i18n'
import { Button } from '../ui/button'
import { PinField } from './PinField'

type Prompt = NonNullable<ReturnType<typeof hiddenIcons.snapshot>['prompt']>
type FormError = { message: string; field?: string }

const errors: Record<string, string> = {
  hidden_password_format: '请输入 6 位数字（0–9）。',
  hidden_password_mismatch: '两次输入的密码不一致。',
  hidden_password_invalid: '密码错误，请重试。',
  hidden_password_required: '请先设置隐藏图标密码。',
}

export function PasswordDialog({ prompt }: { prompt: Prompt }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<FormError>()
  const verify = prompt === 'unlock' || prompt === 'undo'
  const change = prompt === 'change'
  const title = verify ? '解锁隐藏图标' : change ? '修改隐藏图标密码' : '设置隐藏图标密码'
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useLayoutEffect(() => {
    dialog.current?.querySelector('input')?.focus()
  }, [prompt])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    const form = event.currentTarget
    const invalid = form.querySelector<HTMLInputElement>('input:invalid')
    if (invalid) {
      setError({ field: invalid.name, message: errors.hidden_password_format })
      invalid.focus()
      return
    }
    const values = new FormData(form)
    submitting.current = true
    setBusy(true)
    setError(undefined)
    try {
      await hiddenIcons.submit({
        password: String(values.get('password') ?? ''),
        confirmation: String(values.get('confirmation') ?? ''),
        current: change ? String(values.get('current') ?? '') : undefined,
      })
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : String(reason)
      let field: string | undefined
      if (code === 'hidden_password_mismatch') field = 'confirmation'
      if (code === 'hidden_password_invalid') {
        field = change ? 'current' : 'password'
      }
      setError({ field, message: errors[code] ?? '密码操作失败，请重试。' })
      const input = field && form.elements.namedItem(field)
      if (input instanceof HTMLInputElement) {
        input.focus()
        input.select()
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  function pin(name: string, label: string) {
    return (
      <PinField
        name={name}
        label={label}
        readOnly={busy}
        invalid={error?.field === name}
        onEdit={rejected =>
          setError(rejected ? { field: name, message: errors.hidden_password_format } : undefined)
        }
      />
    )
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="hidden-password-title"
      className="window-portal-overlay bg-black/35 text-foreground open:flex"
      onCancel={event => {
        event.preventDefault()
        if (!busy || verify) hiddenIcons.lock()
      }}
      onKeyDown={event => event.stopPropagation()}
    >
      <form
        key={prompt}
        className="m-auto w-[min(22rem,92vw)] space-y-3.5 rounded-card border border-border bg-card p-5 shadow-lg"
        onSubmit={event => void submit(event)}
        autoComplete="off"
        noValidate
      >
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <h2 id="hidden-password-title" className="flex items-center gap-2 font-semibold">
            <LockKeyhole className="h-4 w-4 shrink-0" aria-hidden="true" />
            {translate(title)}
          </h2>
          <span id="six-digit-hint" className="text-xs text-muted-foreground">
            {translate('6 位数字')}
          </span>
        </div>
        {prompt === 'setupHide' && (
          <p className="text-sm text-muted-foreground">
            {translate('设置密码后，将隐藏所选图标。')}
          </p>
        )}
        {prompt === 'undo' && (
          <p className="text-sm text-muted-foreground">{translate('验证密码后将撤销隐藏。')}</p>
        )}
        {change && pin('current', '原密码')}
        {pin('password', verify ? '密码' : '新密码')}
        {!verify && pin('confirmation', '确认新密码')}
        {error && (
          <p id="hidden-password-error" role="alert" className="text-sm text-destructive">
            {translate(error.message)}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            disabled={busy && !verify}
            onClick={hiddenIcons.lock}
          >
            {translate('取消')}
          </Button>
          <Button type="submit" disabled={busy}>
            {translate(busy ? '处理中…' : verify ? '解锁' : '保存')}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
