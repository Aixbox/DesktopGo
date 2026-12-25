import { applyAppearance, type AppearanceSettings } from '../../../lib/appearance'
import { peekSetting } from '../../../lib/settingsStore'
import { previewTheme } from '../../../lib/theme'
import { WINDOW_SIZE_CONFIG, type WindowMode } from '../../../types'
import type { Content } from './protocol'

/** No native resize or settings setter: measure a target-sized grid inside the
 * current webview. zoom scales the preview, not the layout's CSS dimensions. */
export function previewBounds(mode: WindowMode, current: WindowMode) {
  if (mode === current) return undefined
  const { width, height } =
    mode === 'fullscreen'
      ? { width: window.screen.availWidth, height: window.screen.availHeight }
      : WINDOW_SIZE_CONFIG[mode]
  return {
    width,
    height,
    zoom: Math.min(1, window.innerWidth / width, window.innerHeight / height),
  }
}

export async function readAppearance({ settings: { target }, image }: Content) {
  if (target.launchpadBackgroundImage?.resourceId && !image) throw new Error('missing')
  if (
    !Object.keys(target).some(k =>
      /^(themeAccentColor|folderMaterial|selectedForegroundTone|launchpadBackground|launchpadLabelTone)/.test(
        k
      )
    )
  )
    return
  // Never initialize, migrate or repair preferences while measuring a speculative draft.
  const [
    accentColor,
    folderMaterial,
    selectedForegroundTone,
    backgroundImage,
    backgroundBlur,
    backgroundOverlay,
    labelTone,
  ] = await Promise.all([
    target.themeAccentColor ?? peekSetting('themeAccentColor'),
    target.folderMaterial ?? peekSetting('folderMaterial'),
    target.selectedForegroundTone ?? peekSetting('selectedForegroundTone'),
    target.launchpadBackgroundImage ? (image ?? '') : peekSetting('launchpadBackgroundImage'),
    target.launchpadBackgroundBlur ?? peekSetting('launchpadBackgroundBlur'),
    target.launchpadBackgroundOverlay ?? peekSetting('launchpadBackgroundOverlay'),
    target.launchpadLabelTone ?? peekSetting('launchpadLabelTone'),
  ])
  if (
    accentColor == null ||
    folderMaterial == null ||
    selectedForegroundTone == null ||
    backgroundImage == null ||
    backgroundBlur == null ||
    backgroundOverlay == null ||
    labelTone == null
  )
    throw new Error('missing')
  return {
    accentColor,
    folderMaterial,
    selectedForegroundTone,
    backgroundImage,
    backgroundBlur,
    backgroundOverlay,
    labelTone,
  } satisfies AppearanceSettings
}

/** Restore only values we changed and still own; unrelated writes in a second
 * window must not be reverted by closing this projection. */
export function paintPreview(content: Content, appearance?: AppearanceSettings) {
  const root = document.documentElement
  const snapshot = () => new Map(Array.from(root.style, k => [k, root.style.getPropertyValue(k)]))
  const before = snapshot()
  const attrs = ['data-folder-material', 'data-launchpad-background']
  const values = attrs.map(k => root.getAttribute(k))
  const { target } = content.settings
  const restoreTheme = target.themeMode ? previewTheme(target.themeMode) : undefined
  if (appearance) applyAppearance(appearance)
  if (target.iconOpacity !== undefined)
    root.style.setProperty('--launchpad-icon-opacity', String(target.iconOpacity / 100))
  if (target.iconCornerRadius !== undefined)
    root.style.setProperty('--launchpad-icon-corner-radius', `${target.iconCornerRadius}%`)
  const after = snapshot(),
    next = attrs.map(k => root.getAttribute(k))
  return () => {
    for (const k of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(k) === after.get(k) || root.style.getPropertyValue(k) !== (after.get(k) ?? ''))
        continue
      root.style.setProperty(k, before.get(k) ?? '')
    }
    restoreTheme?.()
    attrs.forEach((k, i) => {
      const v = values[i]
      if (v === next[i] || root.getAttribute(k) !== next[i]) return
      if (v === null) root.removeAttribute(k)
      else root.setAttribute(k, v)
    })
  }
}
