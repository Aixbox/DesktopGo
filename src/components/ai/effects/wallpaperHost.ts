import {
  loadBackgroundOriginal,
  MAX_BACKGROUND_FILE_BYTES,
  prepareLaunchpadBackgroundFromBlob,
} from '../../../lib/appearance'
import { peekSetting } from '../../../lib/settingsStore'
import {
  createWallpaperBindings,
  type LocalWallpaper,
  type LocalWallpaperState,
} from '../settings/wallpapers'
import type { SettingsSnapshot } from '../settings/query'
import type { SettingKey, SettingsDraft } from '../contracts/index'
import { desktopEffectsPort, type DesktopConsumers } from './desktop'
import { imageProof } from './proof'
import { observeSettings, wallpaper, type EffectsPort } from './index'

type Version = Pick<SettingsSnapshot, 'baseline' | 'revision'>
export interface WallpaperScope extends Version {
  /** Unique per caller, task and grant generation; never reuse after revocation. */
  scopeId: string
  /** Synchronous trusted grant lookup, not a captured permission boolean. */
  current():
    | (Version & {
        scopeId: string
        authorized: readonly LocalWallpaper[]
        allowOriginal?: boolean
      })
    | null
}
const imageKey = 'launchpadBackgroundImage',
  sourceKey = 'launchpadBackgroundSource'
const hasWall = (keys: readonly SettingKey[]) => keys.includes(imageKey) || keys.includes(sourceKey)
async function readSaved() {
  const [image, source] = await Promise.all([peekSetting(imageKey), peekSetting(sourceKey)])
  return image === null || source === null ? null : { image, source }
}
const same = (a: LocalWallpaper | null, b: LocalWallpaper | null) =>
  !!a && a.image === b?.image && a.source === b.source

/** One host per immutable settings baseline, kept through apply and undo. No raw
 * wallpaper data, content fingerprints or paths go into snapshots or journals. */
export function createDesktopSettingsHost(consumers: DesktopConsumers, scope: WallpaperScope) {
  const { scopeId, baseline, revision } = scope
  const version = { baseline, revision }
  let disposed = false,
    state: Omit<LocalWallpaperState, 'authorized'> | undefined
  let original: LocalWallpaper | undefined, prepared: LocalWallpaper | undefined
  let sequence = 0
  function dispose() {
    disposed = true
    state = original = prepared = undefined
    bindings.forget()
    sequence++
  }
  function current() {
    if (disposed) return null
    let grant: ReturnType<WallpaperScope['current']>
    try {
      grant = scope.current()
    } catch {
      dispose()
      return null
    }
    if (
      !scopeId ||
      !grant ||
      grant.scopeId !== scopeId ||
      grant.baseline !== baseline ||
      grant.revision !== revision
    ) {
      dispose()
      return null
    }
    if (!grant.allowOriginal) prepared = undefined
    return grant
  }
  const bindings = createWallpaperBindings(() => {
    const grant = current()
    if (!grant || !state) return null
    return {
      ...state,
      rollback: original,
      authorized: prepared ? [...grant.authorized, prepared] : grant.authorized,
    }
  })
  const context: NonNullable<DesktopConsumers['wallpaper']> = {
    bindings,
    version,
    get original() {
      if (!original || !current()) throw Error('unavailable')
      return original
    },
    async reload() {
      if (!current()) throw Error('denied')
      const ticket = ++sequence
      const saved = await readSaved()
      if (!saved) {
        state = undefined
        return null
      }
      const [proof, observed] = await Promise.all([
        imageProof(saved.image, saved.source),
        consumers.effective(imageKey).catch(() => null),
      ])
      const latest = await readSaved()
      if (ticket !== sequence || !current() || !same(saved, latest)) throw Error('conflict')
      const installed =
        !!observed &&
        typeof observed === 'object' &&
        'resourceId' in observed &&
        observed.resourceId === proof.resourceId
      if (installed) original ??= saved
      state = { ...version, saved, effective: installed ? saved : undefined }
      return bindings.snapshot()
    },
    matches(image, source) {
      return !!current() && same(state?.saved ?? null, { image, source })
    },
    canRestore(target) {
      if (!current() || !original || !state) return false
      const previous = state
      try {
        state = { ...version, saved: original }
        const saved = bindings.snapshot()?.saved
        return (
          !!saved &&
          saved.launchpadBackgroundImage.resourceId ===
            target.launchpadBackgroundImage?.resourceId &&
          saved.launchpadBackgroundSource === target.launchpadBackgroundSource
        )
      } finally {
        state = previous
      }
    },
  }
  const desktop = desktopEffectsPort({
    ...consumers,
    wallpaper: context,
    async refresh(keys) {
      // System commands have their own readback. In particular, disabling
      // persistence can intentionally destroy the main webview before this call.
      const native = [
        'launchpadShortcut',
        'searchShortcut',
        'launchOnStartup',
        'fileDialogSearchEnabled',
        'desktopTileEnabled',
        'windowPersistent',
        'hideOnIconDragOut',
      ]
      if (keys.every(k => native.includes(k))) return
      if (keys.length === 1 && keys[0] === 'windowMode') {
        const status = await desktop.read(['windowMode'])
        if (status.windowMode?.restart) return
      }
      await consumers.refresh(keys)
    },
  })
  const port: EffectsPort = {
    available(changes, restoring) {
      if (!current()) return false
      if (!hasWall(changes.map(c => c.key))) return true
      const target = Object.fromEntries(changes.map(c => [c.key, c.after.saved]))
      if (restoring) return context.canRestore(target)
      try {
        bindings.previewImage(version, target)
        return true
      } catch {
        return false
      }
    },
    async read(keys) {
      if (!current()) throw Error('denied')
      const result = await desktop.read(keys)
      if (!current()) throw Error('denied')
      return result
    },
    async write(changes, guard, restoring) {
      const check = () => {
        if (!current()) throw Error('denied')
        guard()
      }
      check()
      await desktop.write(changes, check, restoring)
    },
  }
  async function observe(keys: readonly SettingKey[]) {
    const snapshot = await observeSettings(port, keys, version)
    if (hasWall(keys)) {
      // W04 derives the linked accent only when the active policy agrees. A
      // stale or missing policy must never silently suppress/enable extraction.
      if (
        keys.includes('autoExtractThemeColor') &&
        (snapshot.effective?.autoExtractThemeColor === undefined ||
          snapshot.effective.autoExtractThemeColor !== snapshot.saved.autoExtractThemeColor)
      ) {
        snapshot.unavailable = [...new Set([...(snapshot.unavailable ?? []), ...wallpaper])]
      }
      snapshot.wallpapers = bindings.snapshot()?.wallpapers ?? []
    }
    return snapshot
  }
  function image(draft: SettingsDraft) {
    if (!draft.target.launchpadBackgroundImage) return undefined
    // W02 may change the plan revision; scope.revision is the separate settings version.
    if (!current() || draft.baseline !== baseline || !state?.effective) throw Error('conflict')
    return bindings.previewImage(version, draft.target)
  }
  /** Explicit local grant only. The native crop original is never a tool result.
   * Reuse the UI decode/size limits; the high-resolution original stays intact. */
  async function requestOriginal() {
    if (!current()?.allowOriginal) return false
    const uri = await loadBackgroundOriginal()
    if (
      !current()?.allowOriginal ||
      !uri ||
      uri.length > 4 * Math.ceil(MAX_BACKGROUND_FILE_BYTES / 3) + 64
    )
      return false
    const parts = /^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/]+=*)$/i.exec(uri)
    if (!parts) return false
    const bytes = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0))
    if (!bytes.length || bytes.length > MAX_BACKGROUND_FILE_BYTES) return false
    const result = await prepareLaunchpadBackgroundFromBlob(new Blob([bytes], { type: parts[1] }))
    if (!current()?.allowOriginal) return false
    prepared = { source: 'custom', image: result.dataUri, accentColor: result.accentColor }
    return true
  }
  return { port, observe, image, requestOriginal, dispose }
}
