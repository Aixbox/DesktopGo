import {
  isLaunchpadBackgroundDataUri,
  normalizeThemeAccentColor,
} from '../../../lib/appearancePolicy'
import { BUILTIN_WALLPAPERS } from '../../../lib/builtinWallpapers'
import { refuse, success, type PublicSettings, type Result } from '../contracts/index'
import type { SettingsSnapshot, WallpaperRef } from './query'

const builtin = (source: string) => BUILTIN_WALLPAPERS.find(item => `builtin:${item.id}` === source)
const simpleSource = /^(?:wallhaven:[a-z0-9]{1,32}|pexels:[1-9]\d{0,19})$/i
const opaqueSource =
  /^(commons|bing):([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/

/** A public shape check only. An ID is never evidence of authorization. */
export function publicWallpaperSource(s: unknown): s is string {
  return (
    typeof s === 'string' &&
    (s === '' || s === 'custom' || !!builtin(s) || simpleSource.test(s) || opaqueSource.test(s))
  )
}
export function matchesWallpaperSource(resourceId: string, source: string) {
  if (resourceId.startsWith('builtin:') || source.startsWith('builtin:'))
    return source === resourceId && !!builtin(source)
  const opaque = opaqueSource.exec(source)
  return !opaque || resourceId === `wall:${opaque[2]}`
}

/** Host only: existing, locally prepared bytes, never a URL or a feed request. */
export interface LocalWallpaper {
  source: string
  image: string
  accentColor?: string | null
}
type Version = Pick<SettingsSnapshot, 'baseline' | 'revision'>
export interface LocalWallpaperState extends Version {
  saved: LocalWallpaper
  effective?: LocalWallpaper
  /** Recompute from trusted grants and available local assets, not model input or saved state. */
  authorized: readonly LocalWallpaper[]
  /** Retain the original token for rollback only. This does not grant selection. */
  rollback?: LocalWallpaper
}
type Pair = Pick<PublicSettings, 'launchpadBackgroundSource' | 'launchpadBackgroundImage'>
function validLocal({ source, image }: LocalWallpaper) {
  if (typeof source !== 'string' || typeof image !== 'string') return false
  if (!image) return source === ''
  if (builtin(source)?.src === image) return true
  if (!isLaunchpadBackgroundDataUri(image)) return false
  if (source === '' || source === 'custom' || builtin(source) || simpleSource.test(source))
    return true
  // Feed identifiers remain local even when they contain a human-readable title.
  if (/^bing(?:-daily|-history)?:[\w.-]{1,256}$/.test(source)) return true
  return /^commons:File:[^\\/\r\n?#]{1,512}$/u.test(source)
}

/**
 * Create once per caller/grant scope, never register the binding as a capability. Reuse for
 * every read and plan revision in that scope. Only snapshot() is public; the private map is
 * discarded with the session. A new scope must rebuild drafts, not reuse old opaque IDs.
 */
export function createWallpaperBindings(read: () => LocalWallpaperState | null) {
  // Reuse tokens only for identical source/bytes. Retire entries absent from the current read.
  type Tokens = Map<string, Map<string, string>>
  let known: Tokens = new Map()
  function project() {
    const state = read()
    if (!state || !state.baseline || !Number.isSafeInteger(state.revision) || state.revision < 1)
      return null
    const next: Tokens = new Map()
    const grants = new Map<string, LocalWallpaper>()
    function reference(local: LocalWallpaper): WallpaperRef | null {
      if (!validLocal(local) || !local.image) return null
      const { source, image } = local
      const accentColor =
        typeof local.accentColor === 'string' ? normalizeThemeAccentColor(local.accentColor) : null
      if (builtin(source)) return { resourceId: source, source, accentColor }
      const images = next.get(source) ?? new Map<string, string>()
      const token = images.get(image) ?? known.get(source)?.get(image) ?? crypto.randomUUID()
      images.set(image, token)
      next.set(source, images)
      const exposed = source.startsWith('commons:')
        ? `commons:${token}`
        : source.startsWith('bing')
          ? `bing:${token}`
          : source
      return { source: exposed, resourceId: `wall:${token}`, accentColor }
    }
    function pair(local: LocalWallpaper): Pair | null {
      if (!local.image && local.source === '')
        return { launchpadBackgroundImage: { resourceId: null }, launchpadBackgroundSource: '' }
      const ref = reference(local)
      return ref
        ? {
            launchpadBackgroundImage: { resourceId: ref.resourceId },
            launchpadBackgroundSource: ref.source,
          }
        : null
    }
    const saved = pair(state.saved)
    if (!saved) return null
    const effective = state.effective ? pair(state.effective) : null
    const wallpapers: WallpaperRef[] = []
    for (const local of state.authorized) {
      const ref = reference(local)
      if (!ref || !ref.source || grants.has(ref.resourceId)) continue
      grants.set(ref.resourceId, { source: local.source, image: local.image })
      wallpapers.push(ref)
    }
    if (state.rollback) reference(state.rollback)
    known = next
    return {
      grants,
      publicState: {
        baseline: state.baseline,
        revision: state.revision,
        saved,
        effective: effective ?? undefined,
        wallpapers,
      },
    }
  }
  // The local preview and the final write must use exactly the same grants.
  function resolve(expected: Version, target: Partial<Pair>): Result<LocalWallpaper> {
    const live = project()
    if (!live) return refuse('unavailable')
    const { baseline, revision, saved, wallpapers } = live.publicState
    if (expected.baseline !== baseline || expected.revision !== revision) return refuse('conflict')
    if (!('launchpadBackgroundSource' in target || 'launchpadBackgroundImage' in target))
      return refuse('missing')
    const { launchpadBackgroundSource: source, launchpadBackgroundImage: image } = {
      ...saved,
      ...target,
    }
    if (!publicWallpaperSource(source) || !image) return refuse('invalid')
    const id = image.resourceId
    if (id === null && source === '') return success({ source, image: '' })
    if (id === source && builtin(source)) return success({ source, image: builtin(source)!.src })
    const local =
      id && wallpapers.some(ref => ref.resourceId === id && ref.source === source)
        ? live.grants.get(id)
        : undefined
    return local ? success(local) : refuse('denied')
  }
  return {
    forget() {
      known.clear()
    },
    previewImage(expected: Version, target: Partial<Pair>) {
      const resolved = resolve(expected, target)
      if (!resolved.ok) throw new Error(resolved.reason)
      return resolved.value.image
    },
    snapshot() {
      try {
        return project()?.publicState ?? null
      } catch {
        return null
      }
    },
    /**
     * W05 only, inside the authorized write transaction. Supply the selected W04 target
     * (possibly just one changed field); missing half comes from the fresh saved pair.
     * Re-check the plan approval, grants and object versions at commit. Never log callback
     * arguments. Keep rollback originals locally, not as new selectable resources.
     */
    async withResolved(
      expected: Version,
      target: Partial<Pair>,
      consume: (local: LocalWallpaper) => Promise<Result<null>>
    ): Promise<Result<null>> {
      try {
        const local = resolve(expected, target)
        if (!local.ok) return refuse(local.reason)
        const result = await consume(local.value)
        return result.ok ? success(null) : refuse(result.reason)
      } catch {
        return refuse('failed')
      }
    },
  }
}
