import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { translate } from '../../../lib/i18n'
import { withHiddenEntry } from '../../../lib/hiddenIcons'
import type { DesktopIcon, WindowMode } from '../../../types'
import type { PersistedLayout } from '../../icon-grid/model'
import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import { initializeGroupLayout, validMeasurement } from '../groups/baseline'
import { projectGroupLayout } from '../groups/dockProjection'
import { observeGrid, rememberContainer } from './measurement'
import { activeContainer } from './entry'
import { paintPreview, previewBounds, readAppearance } from './appearance'
import {
  channel,
  matches,
  manualDelta,
  PreviewFence,
  sameGrid,
  type Frame,
  type Notice,
  type Request,
} from './protocol'

type Display = Exclude<Request, { action: 'clear' }>
type View = {
  request: Display
  id: string
  key: string
  planNumber: number
  scope: Display['grid']['launchpadGridViewMode']
  layout: PersistedLayout
  icons: DesktopIcon[]
  appearance: Awaited<ReturnType<typeof readAppearance>>
  stop: () => void
  edit: (layout: PersistedLayout) => void
  flush: () => boolean
  apply: () => void
  dismiss: () => void
}
const dragging = () => !!document.querySelector('[data-icon-dragging="true"]')

async function prepare(request: Display, entries: DesktopIcon[]) {
  const { grid, settings, ref } = request
  const mode = grid.launchpadGridViewMode
  const icons = grid.showHiddenIconsEntry
    ? withHiddenEntry(entries, translate('隐藏图标'))
    : entries.filter(i => !i.hiddenEntry)
  const original = await readLayoutStrict(mode)
  const appearance = await readAppearance(request)
  if (request.action === 'measure')
    return { icons, appearance, layout: original ?? { items: [], dockKeys: [], slots: [] } }
  const { preview, measurement } = request
  if (!validMeasurement({ measurement })) throw new Error('invalid')
  if (preview) {
    if (
      !matches(ref, preview) ||
      preview.mode !== mode ||
      !sameGrid(preview.measurement, measurement) ||
      preview.layoutRevision !== (original?.revision ?? 0) ||
      JSON.stringify(original) !== JSON.stringify(preview.original)
    )
      throw new Error('conflict')
    const rendered = projectGroupLayout(preview, grid.dockEnabled)
    if (!rendered.ok) throw new Error(rendered.reason)
    return { icons, appearance, layout: rendered.value }
  }
  const initial = initializeGroupLayout(
    { ...ref, mode, measurement, settings, layoutRevision: original?.revision ?? 0 },
    { paged: null, scroll: null, [mode]: original },
    icons,
    index => translate('网格 {index}', { index: index + 1 }),
    grid.dockEnabled
  )
  if (!initial.ok) throw new Error(initial.reason)
  return { icons, appearance, layout: initial.value.renderLayout }
}

export function usePlanPreview(
  entries: DesktopIcon[],
  blocked: boolean,
  before: () => void,
  windowMode: WindowMode
) {
  const [view, setView] = useState<View | null>(null)
  const [ready, setReady] = useState(false)
  const [, resize] = useState(0)
  const live = useRef<View | null>(null)
  const [fence] = useState(() => new PreviewFence())
  const reset = useCallback(() => {
    live.current?.stop()
    live.current = null
    setView(null)
    setReady(false)
  }, [])
  const current = useEffectEvent(() => ({ entries, blocked, before }))
  useLayoutEffect(() => (view && paintPreview(view.request, view.appearance)) || undefined, [view])
  useEffect(() => {
    const main = getCurrentWindow()
    let disposed = false
    let seq = 0
    const hello = `${channel}:hello`
    const closed = () => {
      fence.close()
      seq = 0
      reset()
    }
    const receive = async (request: Request) => {
      if (disposed || !fence.take(request)) return
      seq = request.seq
      if (request.action === 'clear') {
        reset()
        return
      }
      const frame: Frame = { epoch: request.epoch, seq, ref: request.ref }
      let stopped = false
      const valid = () => !disposed && !stopped && fence.current(frame)
      const notify = (notice: Notice) => {
        if (valid())
          void main.emitTo('ai', channel, notice).catch(() => {
            if (valid()) reset()
          })
      }
      const fail = () => {
        if (valid()) {
          notify({ ...frame, action: 'conflict' })
          reset()
        }
      }
      try {
        if (current().blocked || dragging()) return fail()
        const seed = await prepare(request, current().entries)
        if (!valid()) return
        if (current().blocked || dragging()) return fail()
        rememberContainer(seed.layout, activeContainer(request.grid.launchpadGridViewMode))
        current().before()
        live.current?.stop()
        setReady(false)
        let timer: number | undefined, editTimer: number | undefined, expiry: number | undefined
        let edited: PersistedLayout | undefined
        let acknowledged = false,
          waiting = false,
          changed = false
        const stopProbe = observeGrid(seed.layout, measurement => {
          if (!valid() || waiting || !validMeasurement({ measurement })) return
          window.clearTimeout(timer)
          if (request.action === 'show' && !sameGrid(request.measurement, measurement)) {
            // Send any completed drop against its old geometry first; W02 will
            // measure the resized target when it incorporates that edit.
            if (edited && !dragging() && !flush()) return
            changed = true
            setReady(false)
          }
          timer = window.setTimeout(() => {
            if (!valid() || waiting) return
            if (request.action === 'measure') {
              if (!acknowledged) notify({ ...frame, action: 'measured', measurement })
              acknowledged = true
              return
            }
            if (!sameGrid(request.measurement, measurement)) {
              waiting = true
              notify({ ...frame, action: 'resize', measurement })
              return
            }
            changed = false
            if (!acknowledged) notify({ ...frame, action: 'ready' })
            acknowledged = true
            setReady(true)
          }, 100)
        })
        const flush = () => {
          if (
            !valid() ||
            waiting ||
            changed ||
            !acknowledged ||
            dragging() ||
            request.action !== 'show'
          )
            return false
          if (!edited || !request.preview) return true
          const delta = manualDelta(request.preview, edited, request.grid.dockEnabled)
          edited = undefined
          if (!delta.ok) {
            fail()
            return false
          }
          if (!delta.value) return true
          waiting = true
          setReady(false)
          notify({ ...frame, action: 'edit', edit: delta.value })
          return false
        }
        const key = `${frame.epoch}:${frame.seq}`
        const next: View = {
          ...seed,
          request,
          key,
          id: key,
          scope: request.grid.launchpadGridViewMode,
          planNumber: request.ref.revision,
          stop: () => {
            stopped = true
            stopProbe()
            window.clearTimeout(timer)
            window.clearTimeout(editTimer)
            window.clearTimeout(expiry)
          },
          edit: layout => {
            if (
              !valid() ||
              !acknowledged ||
              waiting ||
              changed ||
              request.action !== 'show' ||
              !request.preview
            )
              return
            edited = layout
            window.clearTimeout(editTimer)
            const send = () => {
              if (!valid()) return
              if (dragging()) editTimer = window.setTimeout(send, 90)
              else flush()
            }
            editTimer = window.setTimeout(send, 90)
          },
          flush,
          dismiss: () => {
            if (!valid()) return
            notify({ ...frame, action: 'dismiss' })
            reset()
          },
          apply: () => {
            if (flush()) {
              waiting = true
              setReady(false)
              notify({ ...frame, action: 'apply' })
            }
          },
        }
        live.current = next
        setView(next)
        if (request.action === 'measure') expiry = window.setTimeout(fail, 15000)
      } catch {
        fail()
      }
    }
    const listeners = [
      main.listen<string>(hello, ({ payload }) =>
        main.emitTo('ai', hello, { connection: payload, epoch: fence.epoch, seq })
      ),
      main.listen<Request>(channel, ({ payload }) => receive(payload)),
      main.listen<Frame>(`${channel}:apply`, ({ payload }) => {
        const active = live.current
        if (active && fence.current(payload) && matches(active.request.ref, payload.ref))
          active.apply()
      }),
      main.listen('desktopgo:ai-closed', closed),
      main.onFocusChanged(({ payload }) => {
        if (!payload) live.current?.flush()
      }),
    ]
    const resized = () => {
      if (live.current) resize(n => n + 1)
    }
    window.addEventListener('resize', resized)
    return () => {
      disposed = true
      live.current?.stop()
      window.removeEventListener('resize', resized)
      listeners.forEach(stop => void stop.then(fn => fn()))
    }
  }, [fence, reset])
  return {
    view,
    ready,
    bounds: view ? previewBounds(view.request.grid.windowMode, windowMode) : undefined,
  }
}
