import { useEffect, useRef, useState } from 'react'
import {
  backupError,
  backupNotice,
  runBackup,
  type Operation,
  type Notice,
  type Result,
} from './backupService'

export function useBackup() {
  const dialog = useRef<HTMLDialogElement>(null)
  const password = useRef<HTMLInputElement>(null)
  const repeat = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<'create' | 'preview'>('create')
  const [result, setResult] = useState<Result>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState<Operation | null>(null)
  const [error, setError] = useState('')
  const running = useRef(false)
  const active = useRef(false)
  const pending = useRef<string | null>(null)
  const review = result && 'review' in result ? result.review : null
  useEffect(() => {
    active.current = true
    void backupNotice().then(
      value => {
        if (active.current) setNotice(value)
      },
      () => {}
    )
    return () => {
      active.current = false
      if (pending.current) void runBackup('cancel', pending.current).catch(() => {})
    }
  }, [])
  function open(action: 'create' | 'preview') {
    setMode(action)
    setError('')
    setResult(null)
    setNotice(null)
    dialog.current?.showModal()
    password.current?.focus()
  }
  async function run(action: Operation, value: string) {
    if (running.current) return
    running.current = true
    pending.current = null
    setBusy(action)
    setError('')
    try {
      const next = await runBackup(action, value)
      if (next && 'review' in next) {
        if (!active.current) {
          await runBackup('cancel', next.review.id)
          return
        }
        pending.current = next.review.id
      } else if (!next || 'created' in next) dialog.current?.close()
      setResult(next)
    } catch (reason) {
      setResult(null)
      setError(backupError(reason))
    } finally {
      running.current = false
      setBusy(null)
    }
  }
  function submit() {
    if (review) return void run('restore', review.id)
    const value = password.current?.value ?? ''
    if ([...value.trim()].length < 10) return setError('请使用至少 10 个字符的密码。')
    if (mode === 'create' && value !== repeat.current?.value)
      return setError('两次输入的密码不一致。')
    clearFields()
    void run(mode, value)
  }
  function clearFields() {
    if (password.current) password.current.value = ''
    if (repeat.current) repeat.current.value = ''
  }
  function cancel() {
    if (running.current) return
    clearFields()
    if (review) void run('cancel', review.id)
    else dialog.current?.close()
  }
  return {
    dialog,
    password,
    repeat,
    mode,
    notice,
    review,
    busy,
    error,
    result,
    open,
    submit,
    cancel,
  }
}
