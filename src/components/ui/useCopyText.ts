import { useEffect, useState } from 'react'
import { translate } from '@/lib/i18n'
import { useToast } from './toast'

async function copyText(content: string) {
  try {
    await navigator.clipboard.writeText(content)
    return true
  } catch {
    // Some WebViews only allow copying the current selection.
    const focused = document.activeElement
    const textarea = document.createElement('textarea')
    textarea.value = content
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    try {
      textarea.select()
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      textarea.remove()
      if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
    }
  }
}

export function useCopyText(content: string) {
  const [copied, setCopied] = useState(false)
  const toast = useToast()
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    if (await copyText(content)) setCopied(true)
    else toast.error(translate('复制失败，请选中文本后手动复制。'))
  }
  return { copied, copy }
}
