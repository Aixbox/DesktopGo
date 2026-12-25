import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import type {
  ChangePlan,
  GridMeasurement,
  PlanRef,
  Result,
  SettingsDraft,
  SettingDiff,
} from '../contracts'
import type { PlanCoordinator } from '../plans'
import { targetGrid } from '../settings/plan'
import type { SettingsSnapshot } from '../settings/query'
import { channel, matches, type GridTarget, type Request, type Notice } from './protocol'

interface Host {
  plans: Pick<PlanCoordinator, 'preview' | 'get' | 'edit' | 'revise'>
  snapshot: () => SettingsSnapshot
  /** Resolve local wallpaper handles only through trusted W04 bindings. */
  image?: (settings: SettingsDraft) => string | undefined
  onPlan: (plan: ChangePlan) => void
  onApply: (ref: PlanRef) => void
  onDismiss: (ref: PlanRef) => void
  onError: (error: unknown) => void
}
function unwrap<T>(result: Result<T>) {
  if (!result.ok) throw new Error(result.reason)
  return result.value
}
const onlyRef = ({ planId, revision }: PlanRef) => ({ planId, revision })

/** W08 owns the coordinator and confirmation UI. No submission capability is
 * passed to this client. W02 can use measure directly as its pipeline port. */
export async function connectLaunchpadPreview(host: Host) {
  const chat = getCurrentWindow()
  const connection = crypto.randomUUID()
  let epoch = '',
    seq = 0,
    generation = 0,
    disposed = false
  let active: Request | undefined
  let pending: ((notice?: Notice) => void) | undefined
  let ready = false
  let consumed = 0
  let measurementGeneration = 0
  const send = (req: Request) => chat.emitTo('main', channel, req)
  const clear = async () => {
    generation++
    const last = active
    active = undefined
    ready = false
    pending?.()
    if (last) await send({ epoch, seq: ++seq, action: 'clear', ref: last.ref })
  }
  const request = async (req: Request) => {
    if (disposed || !epoch) throw new Error('unavailable')
    pending?.()
    active = req
    ready = false
    return new Promise<GridMeasurement>((resolve, reject) => {
      const finish = (notice?: Notice) => {
        window.clearTimeout(timer)
        if (pending === finish) pending = undefined
        if (notice?.action === 'measured') resolve(notice.measurement)
        else if (notice?.action === 'ready' && req.action === 'show') {
          ready = true
          resolve(req.measurement)
        } else reject(new Error(notice?.action ?? 'cancelled'))
      }
      const timer = window.setTimeout(() => {
        finish()
        if (active === req) void clear().catch(host.onError)
      }, 8000)
      pending = finish
      void send(req).catch(() => finish())
    })
  }
  const content = (settings: SettingsDraft) => {
    const snapshot = host.snapshot()
    const grid = unwrap(targetGrid(snapshot, settings)).settings as GridTarget
    const {
      launchpadGridViewMode,
      windowMode,
      dockEnabled,
      drawerModeEnabled,
      iconSize,
      titleLineCount,
      showHiddenIconsEntry,
    } = grid
    return {
      settings,
      grid: {
        launchpadGridViewMode,
        windowMode,
        dockEnabled,
        drawerModeEnabled,
        iconSize,
        titleLineCount,
        showHiddenIconsEntry,
      },
      image: host.image?.(settings),
    }
  }
  const measure = async (settings: SettingsDraft, ref: PlanRef) => {
    const input = content(settings)
    const token = generation
    const measurementToken = ++measurementGeneration
    await invoke('activate_main_window')
    if (token !== generation || measurementToken !== measurementGeneration)
      throw new Error('cancelled')
    return request({ ...input, action: 'measure', epoch, seq: ++seq, ref: onlyRef(ref) })
  }
  const show = async (ref: PlanRef) => {
    const token = ++generation
    const plan = unwrap(await host.plans.get(ref))
    if (!matches(plan, ref) || plan.state !== 'preview') throw new Error('conflict')
    const preview = unwrap(await host.plans.preview(ref))
    if (token !== generation || (preview && !matches(preview, ref))) throw new Error('cancelled')
    const diffs = plan.diffs.filter(
      (d): d is SettingDiff =>
        d.kind === 'setting' && plan.selectedDiffIds.includes(d.id) && d.preview === 'live'
    )
    if (!preview && !diffs.length) return clear()
    const settings = preview?.settings ?? {
      version: 1,
      baseline: plan.context.baseline,
      revision: host.snapshot().revision,
      diffs,
      target: Object.fromEntries(diffs.map(d => [d.key, d.target])),
    }
    const measurement = preview?.measurement ?? (await measure(settings, ref))
    if (token !== generation) throw new Error('cancelled')
    await request({
      ...content(settings),
      action: 'show',
      epoch,
      seq: ++seq,
      ref: onlyRef(ref),
      measurement,
      preview,
    })
  }
  const receive = async (n: Notice) => {
    if (!active || n.epoch !== epoch || n.seq !== active.seq || !matches(active.ref, n.ref)) return
    if (n.action === 'dismiss' || n.action === 'conflict') {
      pending?.(n)
      await clear()
      if (n.action === 'conflict') host.onError(new Error('conflict'))
      host.onDismiss(n.ref)
      return
    }
    if (n.action === 'measured' || n.action === 'ready') {
      if ((n.action === 'measured') === (active.action === 'measure')) pending?.(n)
      return
    }
    if (active.action !== 'show' || consumed === n.seq) return
    if (n.action === 'apply') {
      if (!ready) return
      consumed = n.seq
      ready = false
      const plan = unwrap(await host.plans.get(n.ref))
      if (active?.seq === n.seq && plan.state === 'preview' && matches(plan, n.ref))
        host.onApply(n.ref)
      return
    }
    if (n.action !== 'resize' && n.action !== 'edit') return
    if (n.action === 'edit' && (!ready || !matches(n.edit, n.ref))) return
    consumed = n.seq
    ready = false
    const token = generation
    if (!active.preview) {
      await show(n.ref)
      return
    }
    const revised = unwrap(
      await (n.action === 'edit'
        ? host.plans.edit(n.edit)
        : host.plans.revise(n.ref, { remeasure: true }))
    )
    if (token !== generation || disposed) return
    host.onPlan(revised)
    if (revised.state === 'preview') await show(revised)
    else await clear()
  }
  const stop = await chat.listen<Notice>(
    channel,
    ({ payload }) => void receive(payload).catch(host.onError)
  )
  const hello = `${channel}:hello`
  try {
    await new Promise<void>((resolve, reject) => {
      let off: (() => void) | undefined
      const timer = window.setTimeout(() => {
        off?.()
        reject(new Error('unavailable'))
      }, 5000)
      void chat
        .listen<{ connection: string; epoch: string; seq: number }>(hello, ({ payload }) => {
          if (payload.connection !== connection) return
          epoch = payload.epoch
          seq = payload.seq
          window.clearTimeout(timer)
          off?.()
          resolve()
        })
        .then(stop => {
          off = stop
          return chat.emitTo('main', hello, connection)
        })
        .catch(reject)
    })
  } catch (error) {
    stop()
    throw error
  }
  return {
    measure,
    show,
    clear,
    requestApply: async (ref: PlanRef) => {
      if (!active || !ready || !matches(active.ref, ref)) throw new Error('conflict')
      await chat.emitTo('main', `${channel}:apply`, { epoch, seq: active.seq, ref: onlyRef(ref) })
    },
    isReady: (ref: PlanRef) => !!active && ready && matches(active.ref, ref),
    dispose: async () => {
      disposed = true
      stop()
      await clear()
    },
  }
}
