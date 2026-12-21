import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { LockKeyhole } from 'lucide-react'
import { hiddenIcons } from '@/lib/hiddenIcons'
import { translate } from '@/lib/i18n'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

type Prompt = NonNullable<ReturnType<typeof hiddenIcons.snapshot>['prompt']>

const errors: Record<string, string> = {
  hidden_password_empty: '请输入非空密码。',
  hidden_password_mismatch: '两次输入的密码不一致。',
  hidden_password_invalid: '密码错误，请重试。',
  hidden_password_required: '请先设置隐藏图标密码。',
}

function PasswordField({ name, label }: { name: string; label: string }) {
  return (
    <label className="block space-y-1 text-sm">
      <span>{translate(label)}</span>
      <Input type="password" name={name} required autoComplete="off" spellCheck={false} />
    </label>
  )
}

export function PasswordDialog({ prompt }: { prompt: Prompt }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const verify = prompt === 'unlock' || prompt === 'undo'
  const title = verify
    ? '解锁隐藏图标'
    : prompt === 'change'
      ? '修改隐藏图标密码'
      : '设置隐藏图标密码'
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const values = new FormData(form)
    setBusy(true)
    setError('')
    try {
      await hiddenIcons.submit({
        password: String(values.get('password') ?? ''),
        confirmation: String(values.get('confirmation') ?? ''),
        current: prompt === 'change' ? String(values.get('current') ?? '') : undefined,
      })
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : String(reason)
      setError(errors[code] ?? '密码操作失败，请重试。')
      const input = form.querySelector('input')
      input?.focus()
      input?.select()
    } finally {
      setBusy(false)
    }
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
        className="m-auto w-[min(22rem,92vw)] space-y-4 rounded-card border border-border bg-card p-5 shadow-lg"
        onSubmit={event => void submit(event)}
        autoComplete="off"
      >
        <h2 id="hidden-password-title" className="flex items-center gap-2 font-semibold">
          <LockKeyhole className="h-4 w-4" aria-hidden="true" />
          {translate(title)}
        </h2>
        {prompt === 'setupHide' && (
          <p className="text-sm text-muted-foreground">
            {translate('设置密码后，将隐藏所选图标。')}
          </p>
        )}
        {prompt === 'undo' && (
          <p className="text-sm text-muted-foreground">{translate('验证密码后将撤销隐藏。')}</p>
        )}
        {prompt === 'change' && <PasswordField name="current" label="原密码" />}
        <PasswordField name="password" label={verify ? '密码' : '新密码'} />
        {!verify && <PasswordField name="confirmation" label="确认新密码" />}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {translate(error)}
          </p>
        )}
        <div className="flex justify-end gap-2">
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
