import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { open } from '@tauri-apps/plugin-dialog'
import { loadCustomNames } from '@/lib/customNamesStore'
import { hiddenIcons } from '@/lib/hiddenIcons'
import { translate } from '@/lib/i18n'
import { useIconStore } from '@/stores/iconStore'
import type { DesktopIcon } from '@/types'
import { AddIconDialog, type AddIconDialogDraft } from '../icons/AddIconDialog'
import { loadIconEditDraft, saveIconEdit } from '../icons/iconEdit'
import { ToastProvider, useToast } from '../ui/toast'

interface HiddenIconEditorProps {
  access: string
  icon: DesktopIcon
  onClose: () => void
  onSaved: () => Promise<void>
}

export function HiddenIconEditor({ access, icon, onClose, onSaved }: HiddenIconEditorProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [session, setSession] = useState<{ draft: AddIconDialogDraft; host: HTMLElement }>()
  const toast = useToast()

  // Keep both editor portals in the native top layer and the parent folder inert.
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  useEffect(() => {
    let active = true
    const host = dialog.current!
    // Settings can open the editor before the launchpad store is hydrated.
    void Promise.all([loadCustomNames(), loadIconEditDraft(icon, icon.name, access)])
      .then(([names, draft]) => {
        if (!active || hiddenIcons.snapshot().access !== access) return
        setSession({
          draft: { ...draft, displayName: names[icon.path] ?? draft.displayName },
          host,
        })
      })
      .catch(() => {
        if (!active || hiddenIcons.snapshot().access !== access) return
        hiddenIcons.lock()
        toast.error(translate('加载隐藏图标失败，请重新解锁。'))
      })
    return () => {
      active = false
    }
  }, [access, icon, toast])

  async function save(draft: AddIconDialogDraft) {
    if (hiddenIcons.snapshot().access !== access) return
    try {
      await saveIconEdit(icon.id, draft, access)
    } catch (error) {
      if (hiddenIcons.snapshot().access !== access) return
      if (error !== 'hidden_icons_locked') throw error
      hiddenIcons.lock()
      toast.error(translate('加载隐藏图标失败，请重新解锁。'))
      return
    }
    const names = await loadCustomNames()
    if (icon.path in names) {
      useIconStore.setState({ customNames: names })
      useIconStore.getState().clearCustomName(icon.path)
    }
    if (hiddenIcons.snapshot().access === access) await onSaved()
  }

  return (
    <dialog
      ref={dialog}
      data-hidden-editor
      aria-label={translate('编辑图标信息')}
      className="m-0 h-full max-h-none w-full max-w-none bg-transparent p-0 text-foreground backdrop:bg-transparent"
      onKeyDown={event => event.stopPropagation()}
      onCancel={event => {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
    >
      {session ? (
        <div className="relative z-[400]">
          <ToastProvider>
            <AddIconDialog
              open
              portalContainer={session.host}
              openDialog={options =>
                hiddenIcons.pickFile(
                  access,
                  () => open(options),
                  async () => document.hasFocus() || getCurrentWindow().isFocused()
                )
              }
              initialDraft={session.draft}
              onSubmitDraft={save}
              onOpenChange={next => {
                if (!next) onClose()
              }}
            />
          </ToastProvider>
        </div>
      ) : (
        <p role="status" className="m-auto w-fit rounded-card bg-card p-4">
          {translate('图标库加载中...')}
        </p>
      )}
    </dialog>
  )
}
