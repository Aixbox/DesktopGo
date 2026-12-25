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
    if (running.current) return
    setResult(null)
    setNotice(null)
    dialog.current?.showModal()
    void run(action)
  }
  async function run(...args: Parameters<typeof runBackup>) {
    if (running.current) return
    running.current = true
    pending.current = null
    setBusy(args[0])
    setError('')
    try {
      const next = await runBackup(...args)
      if (next && 'review' in next) {
        if (!active.current) {
          await runBackup('cancel', next.review.id)
          return
        }
        pending.current = next.review.id
      } else if (!next || 'created' in next) dialog.current?.close()
      setResult(next)
    } catch (reason) {
      dialog.current?.close()
      setResult(null)
      setError(backupError(reason))
    } finally {
      running.current = false
      setBusy(null)
    }
  }
  function confirmRestore() {
    if (review) void run('restore', review.id)
  }
  function cancel() {
    if (running.current) return
    if (review) void run('cancel', review.id)
    else dialog.current?.close()
  }
  return {
    dialog,
    notice,
    review,
    busy,
    error,
    result,
    open,
    confirmRestore,
    cancel,
  }
}
