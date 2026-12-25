import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useIconStore } from '@/stores/iconStore'
import { translate } from '@/lib/i18n'
import type { LaunchpadPreview, LayoutRequest } from '../ai/organizeService'
import type { PersistedLayout } from '../icon-grid/model'

type MainRequest = LayoutRequest | { id: string; action: 'flushBackup' } | {id:string;action:'cli';input:import('../ai/cli/protocol').Envelope}

type ActivePreview = LaunchpadPreview & {
  id: string
  key: string
  snapshotId?: string
  planNumber?: number
}

function notifyEdit(active: ActivePreview) {
  if (!active.previewRevision) return
  void getCurrentWindow()
    .emitTo('ai', 'desktopgo:preview-edited', {
      id: active.id,
      revision: active.previewRevision,
      layout: active.layout,
    })
    .catch(error => console.error('Failed to sync layout draft:', error))
}

export function useLayoutRequests(
  blocked: boolean,
  refresh: () => void,
  beforePreview: () => void
) {
  const busy = useRef(false)
  const locked = useRef(blocked)
  const [preview, setPreview] = useState<ActivePreview | null>(null)
  // Keep edits out of the hydration props: feeding each drop back into the grid resets it.
  const current = useRef<ActivePreview | null>(null)
  const closedKey = useRef<string | null>(null)
  const notifyTimer = useRef<number | undefined>(undefined)
  const editPreview = useCallback(
    (layout: PersistedLayout) => {
      const active = current.current
      if (!preview || !active || active.id !== preview.id) return
      const revision = (active.previewRevision ?? 0) + 1
      const edited = { ...active, layout, previewRevision: revision }
      current.current = edited
      window.clearTimeout(notifyTimer.current)
      const notify = () => {
        if (current.current !== edited) return
        if (document.querySelector('[data-icon-dragging="true"]')) {
          notifyTimer.current = window.setTimeout(notify, 100)
          return
        }
        notifyTimer.current = undefined
        notifyEdit(edited)
      }
      notifyTimer.current = window.setTimeout(notify, 100)
    },
    [preview]
  )
  const flushEdit = useCallback(() => {
    if (notifyTimer.current === undefined) return
    window.clearTimeout(notifyTimer.current)
    notifyTimer.current = undefined
    if (current.current) notifyEdit(current.current)
  }, [])
  const generation = useRef(0)
  const dismiss = useCallback(() => {
    flushEdit()
    generation.current++
    if (current.current) closedKey.current = current.current.key
    current.current = null
    setPreview(null)
  }, [flushEdit])
  const exitPreview = useCallback(() => {
    if (!preview || current.current?.id !== preview.id) return
    dismiss()
    void getCurrentWindow()
      .emitTo('ai', 'desktopgo:dismiss-preview', preview.key)
      .catch(error => console.error('Failed to notify AI of preview dismissal:', error))
  }, [dismiss, preview])
  useEffect(() => {
    locked.current = blocked
  }, [blocked])
  useEffect(() => {
    const main = getCurrentWindow()
    const closed = main.listen('desktopgo:ai-closed', dismiss)
    const editing = () =>
      locked.current ||
      document.querySelector('[data-icon-dragging="true"], [data-plan-preview="true"]')
    const focus = main.onFocusChanged(({ payload: focused }) => {
      if (!focused && !editing()) flushEdit()
    })
    const unlisten = main.listen<MainRequest>('desktopgo:layout-request', async event => {
      const request = event.payload
      const reply = (output: unknown, error?: string) =>
        invoke('complete_layout_request', { id: request.id, output, error })
      if (request.action === 'flushBackup') {
        if (busy.current || editing() || current.current) return reply(null, 'busy')
        try {
          const { flushBackupLayouts } = await import('../icon-grid/services/layoutStore')
          await flushBackupLayouts()
          return reply(true)
        } catch {
          return reply(null, 'flush')
        }
      }
      if(request.action==='cli'){
        const {command,input}=request.input
        const control=['result','revoke'].includes(command)||command==='call'&&['result','cancel','revoke'].includes(String(input.action))
        if(!control&&(busy.current||editing()||current.current))return reply(null,'conflict')
        if(!control)busy.current=true
        try{
          const [{handleCli},{desktopEffectsPort},{mainConsumers}]=await Promise.all([import('../ai/cli/protocol'),import('../ai/effects/desktop'),import('../ai/conversation/consumers')])
          const blocked=()=>!!(editing()||current.current)
          const result=await handleCli(request.input,{
            port:desktopEffectsPort(mainConsumers(useIconStore.getState,blocked,()=>true)),
            env:{current:()=>{const state=useIconStore.getState();if(blocked()||state.error||state.loading)throw Error();return state},refresh,showPreview(){throw Error()},currentPreview(){throw Error()},defaultScrollGroupName:i=>translate('网格 {index}',{index:i+1})},
            measure:async({layout})=>{if(!layout?.columns||!layout.geometryKey||!layout.pageSize)throw Error();return {columns:layout.columns,rows:Math.ceil(layout.pageSize/layout.columns),geometryKey:layout.geometryKey,width:window.innerWidth,height:window.innerHeight}}
          })
          return reply(result)
        }catch(error){const {PlanError}=await import('../ai/plans/journal');return reply(null,error instanceof PlanError?error.reason:'unavailable')}
        finally{if(!control)busy.current=false}
      }
      // A pending local approval blocks layout operations, not its own revocation.
      if (request.action === 'result' || request.action === 'revoke') {
        try {
          const { cliPlan } = await import('../ai/plans/cli')
          return reply(await cliPlan(request.action, request.input.planId ?? ''))
        } catch (error) {
          return reply(null, error instanceof Error ? error.message : 'unavailable')
        }
      }
      if (request.action === 'previewStatus')
        return reply({
          id: current.current?.id ?? null,
          closedKey: closedKey.current,
          revision: current.current?.previewRevision ?? 0,
          layout: current.current?.layout,
        })
      if (
        request.action === 'snapshot' &&
        request.input.snapshotId &&
        request.input.snapshotId === current.current?.snapshotId
      ) {
        request.input.previewId = current.current.id
      }
      if (request.action === 'clearPreview') {
        if (!request.input.previewKey || request.input.previewKey === current.current?.key)
          dismiss()
        return reply({ ok: true })
      }
      if (request.action === 'showPreview' && request.input.previewKey === closedKey.current) {
        return reply(null, '预览已取消。')
      }
      const busyError = new Error('启动台正在编辑布局，请稍后重试。')
      const replyBusy = (message = busyError.message) =>
        request.action === 'showPreview' ? reply({ busy: true }) : reply(null, message)
      if (busy.current || editing()) return replyBusy()
      busy.current = true
      const token = generation.current
      try {
        const { organize } = await import('../ai/organizeService')
        // Read commands consume the already-mounted catalog. Never trigger library
        // updates or migration while listing, validating or generating a draft.
        if (['snapshot', 'showPreview', 'commit'].includes(request.action))
          await useIconStore.getState().fetchIcons('ifChanged')
        const { error, loading } = useIconStore.getState()
        if (error) throw new Error(error)
        if (loading) return replyBusy('正在加载图标，请稍后重试。')
        const result = await organize(request, {
          current: () => {
            if (editing()) throw busyError
            return useIconStore.getState()
          },
          defaultScrollGroupName: index => translate('网格 {index}', { index: index + 1 }),
          showPreview: next => {
            if (token !== generation.current) throw new Error('预览已取消。')
            if (editing()) throw busyError
            const source = request.input.sourcePreview
            if (
              source &&
              (source.id !== current.current?.id ||
                source.revision !== (current.current.previewRevision ?? 0))
            ) {
              throw new Error('预览已手动调整，请基于最新布局重试。')
            }
            flushEdit()
            beforePreview()
            current.current = {
              ...next,
              id: request.id,
              key: request.input.previewKey ?? request.id,
              snapshotId: request.input.snapshotId,
              planNumber: request.input.planNumber,
            }
            // A hidden webview can delay rendering until activation. Commit the
            // preview bar and its grid props before acknowledging this version.
            flushSync(() => setPreview(current.current))
          },
          currentPreview: id => {
            if (current.current?.id !== id || editing()) throw new Error('预览已取消。')
            return current.current
          },
          refresh: () => {
            dismiss()
            refresh()
            void useIconStore.getState().fetchIcons('ifChanged')
          },
        })
        return reply(request.action === 'showPreview' ? { id: request.id } : result)
      } catch (error) {
        if (error === busyError) return replyBusy()
        return reply(null, String(error))
      } finally {
        busy.current = false
      }
    })
    return () => {
      flushEdit()
      void closed.then(dispose => dispose())
      void focus.then(dispose => dispose())
      void unlisten.then(dispose => dispose())
    }
  }, [beforePreview, dismiss, flushEdit, refresh])
  return { preview, editPreview, dismiss: exitPreview }
}
