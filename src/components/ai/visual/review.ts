import type { AiConfig } from '../../../lib/aiConfigStore'
import type { SettingValueMap } from '../../../lib/settingsStore'
import { isLaunchpadBackgroundImage } from '../../../lib/appearancePolicy'
import { BUILTIN_WALLPAPERS } from '../../../lib/builtinWallpapers'
import {
  measureWallpaper,
  suggestTheme,
  type VisualBaseline,
  type ThemeSuggestion,
} from './palette'
import { requestAccent, visionRecipient } from './vision'
import type { VisualUsageListener } from './usage'

type Selection = VisualBaseline &
  Pick<SettingValueMap, 'launchpadBackgroundImage' | 'launchpadBackgroundSource'>
export type ReviewContext = {
  /** Opaque app-generated plan baseline, never a path or a source key. */
  revision: number
  /** Abort on caller, settings, wallpaper, capability or permission changes. */
  signal: AbortSignal
  isCurrent: () => boolean
  onUsage?: VisualUsageListener
  beforeSend?: () => Promise<boolean>
}
export type VisualCandidate = { revision: number; suggestion: ThemeSuggestion }

function localSource({
  launchpadBackgroundImage: image,
  launchpadBackgroundSource: key,
}: Selection) {
  if (!isLaunchpadBackgroundImage(image)) return null
  if (image.startsWith('/'))
    return BUILTIN_WALLPAPERS.some(item => item.src === image && `builtin:${item.id}` === key)
      ? image
      : null
  // Gallery selections are compressed to a local data URI too. Never dereference the source key.
  return /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(image) ? image : null
}

async function sample(src: string, active: () => boolean) {
  const image = new Image()
  image.src = src
  await image.decode()
  if (!active() || !image.naturalWidth || !image.naturalHeight) return null
  const scale = Math.min(1, 256 / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return {
    samples: ctx.getImageData(0, 0, canvas.width, canvas.height).data,
    preview: (target: HTMLCanvasElement) => {
      target.width = canvas.width
      target.height = canvas.height
      target.getContext('2d')?.drawImage(canvas, 0, 0)
    },
    thumbnail: () => canvas.toDataURL('image/jpeg', 0.75).split(',')[1],
  }
}

/** Internal session factory: grant is one-shot and scoped to the decoded object, never to chat. */
export function createReview(
  settings: Selection,
  context: ReviewContext,
  ai?: AiConfig,
  send = requestAccent
) {
  const src = localSource(settings)
  const {
    themeMode,
    themeAccentColor,
    launchpadLabelTone,
    selectedForegroundTone,
    launchpadBackgroundOverlay,
  } = settings
  const baseline = {
    themeMode,
    themeAccentColor,
    launchpadLabelTone,
    selectedForegroundTone,
    launchpadBackgroundOverlay,
  }
  const config = ai && { ...ai, customPrompt: '', modelOptions: [] }
  const recipient = visionRecipient(config)
  const { revision, signal, isCurrent, onUsage } = context
  const valid = () =>
    !signal.aborted && Number.isSafeInteger(revision) && revision >= 0 && isCurrent()
  return Object.freeze({
    revision,
    recipient,
    signal,
    valid,
    async analyze(stop: AbortSignal) {
      const active = () => !stop.aborted && valid()
      if (!src || !active()) return null
      try {
        const frame = await sample(src, active)
        if (!frame || !active()) return null
        const metrics = measureWallpaper(frame.samples, launchpadBackgroundOverlay)
        if (!metrics) return null
        const local = suggestTheme(metrics, baseline)
        const cancel = new AbortController()
        const combined = AbortSignal.any([signal, stop, cancel.signal])
        const permitted = () => active() && !combined.aborted
        let used = false
        return {
          local,
          preview: frame.preview,
          revoked: () => cancel.signal.aborted,
          revoke: () => cancel.abort(),
          async confirmOnce() {
            if (used || !recipient || !config || !permitted()) return null
            used = true
            try {
              if (context.beforeSend && !(await context.beforeSend())) return null
              if (!permitted()) return null
              const data = frame.thumbnail()
              if (!data || !permitted()) return null
              const accent = await send(config, data, combined, permitted, onUsage)
              if (accent && permitted()) {
                const next = suggestTheme(metrics, baseline, accent)
                if (next.source === 'vision') return next
              }
            } catch {
              /* Never bubble transport errors or image contents into chat. */
            }
            return null
          },
        }
      } catch {
        return null
      }
    },
  })
}

export type WallpaperReview = ReturnType<typeof createReview>
export type LocalReview = NonNullable<Awaited<ReturnType<WallpaperReview['analyze']>>>

/** Call only from the trusted picker/settings, never from model or CLI parameters. */
export function selectWallpaper(
  settings: Selection,
  context: ReviewContext,
  ai?: AiConfig
): WallpaperReview {
  return createReview(settings, context, ai)
}
