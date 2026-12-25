import { loadAiConfig, watchAiConfig } from '../../../lib/aiConfigStore'
import { usageSessionRef } from '../../../lib/aiUsage/index'
import { getStore } from '@tauri-apps/plugin-store'
import { storePath } from '../../../lib/storePath'
import { peekSetting } from '../../../lib/settingsStore'
import { usageAccess } from '../../settings/aiUsage/ready'
import { selectWallpaper, type VisualCandidate } from '../visual/review'
import { equal } from '../plans/layout'
import { ensure, unwrap } from '../plans/journal'
import type { ProductInput } from './task'
const keys = [
  'launchpadBackgroundImage',
  'launchpadBackgroundSource',
  'launchpadBackgroundOverlay',
  'themeMode',
  'themeAccentColor',
  'launchpadLabelTone',
  'selectedForegroundTone',
] as const
async function snapshot() {
  const entries = await Promise.all(keys.map(async key => [key, await peekSetting(key)] as const))
  ensure(
    entries.every(([, value]) => value != null),
    'unavailable'
  )
  return Object.fromEntries(entries) as Parameters<typeof selectWallpaper>[0]
}
export async function createVisual({ signal, ws, valid, verify, show, notify }: ProductInput) {
  const ctx = ws.context(),
    abort = new AbortController(),
    combined = AbortSignal.any([signal, abort.signal])
  const listeners: (() => void)[] = []
  function invalidate() {
    abort.abort()
    listeners.splice(0).forEach(f => f())
  }
  signal.addEventListener('abort', invalidate, { once: true })
  const current = () => valid() && !combined.aborted && ws.context() === ctx
  const add = (off: () => void) => {
    if (!current()) off()
    else listeners.push(off)
  }
  try {
    // onSettingChange runs migration; an analysis must never seed or repair settings.
    const existing = await getStore(storePath('settings.json'))
    ensure(existing, 'unavailable')
    for (const key of keys) add(await existing.onKeyChange(key, invalidate))
    add(await watchAiConfig(invalidate))
    const [settings, config] = await Promise.all([snapshot(), loadAiConfig()])
    const revision = ctx.authorizationVersion
    let sessionRef = '',
      meter = Promise.resolve()
    const log: { phase: string; at: number }[] = []
    const fresh = async () =>
      current() &&
      (await verify()) &&
      equal(settings, await snapshot()) &&
      equal(config, await loadAiConfig()) &&
      current()
    ensure(await fresh(), 'conflict')
    const review = selectWallpaper(
      settings,
      {
        revision,
        signal: combined,
        isCurrent: current,
        async beforeSend() {
          if (!current() || !(await usageAccess.ready())) return false
          sessionRef = await usageSessionRef(ctx.sessionId)
          return fresh()
        },
        onUsage(event) {
          // Preserve a late terminal event even after the card was closed. Serialize
          // running and terminal reports; never retry a dispatched image.
          meter = meter
            .then(async () => {
              unwrap(
                await usageAccess.port.record({
                  ...event,
                  taskId: ctx.taskId,
                  sessionRef,
                  taskType: 'visual',
                })
              )
            })
            .catch(() => {
              log.push({ phase: 'usage-unavailable', at: Date.now() })
              notify()
            })
          return meter
        },
      },
      config
    )
    return {
      review,
      log,
      clear() {
        log.length = 0
        notify()
      },
      record({ phase }: { phase: string }) {
        log.push({ phase, at: Date.now() })
        notify()
      },
      async preview({ revision: ref, suggestion }: VisualCandidate) {
        ensure(ctx.mode === 'collaborate' && ref === revision && (await fresh()), 'conflict')
        const changes = Object.entries(suggestion.after).map(([key, value]) => ({
          op: 'set',
          key,
          value,
        }))
        ensure(changes.length, 'missing')
        ensure(
          changes.every(d =>
            [
              'themeMode',
              'themeAccentColor',
              'launchpadLabelTone',
              'selectedForegroundTone',
            ].includes(d.key)
          ),
          'denied'
        )
        unwrap(
          await ws.registry.execute(
            { id: 'settings.plan', version: 1, args: { changes } },
            { callId: crypto.randomUUID(), signal: combined, context: ctx, confirmation: null }
          )
        )
        await show()
      },
    }
  } catch (e) {
    invalidate()
    throw e
  }
}
