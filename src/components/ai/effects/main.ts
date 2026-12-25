import {
  installAppearance,
  currentAppearance,
  type AppearanceSettings,
} from '../../../lib/appearance'
import { backgroundBlurToPixels, FOREGROUND_TONE_COLOR } from '../../../lib/appearancePolicy'
import { peekSetting } from '../../../lib/settingsStore'
import { getCurrentLanguage } from '../../../lib/i18n/language'
import type { SettingKey } from '../contracts/index'
import type { DesktopConsumers } from './desktop'
import { automaticColorPolicy, currentEntries, openFocusPolicy } from './policies'
import { imageProof } from './proof'

export const appearanceFields = {
  themeAccentColor: 'accentColor',
  folderMaterial: 'folderMaterial',
  selectedForegroundTone: 'selectedForegroundTone',
  launchpadBackgroundImage: 'backgroundImage',
  launchpadBackgroundSource: 'backgroundSource',
  launchpadBackgroundOverlay: 'backgroundOverlay',
  launchpadBackgroundBlur: 'backgroundBlur',
  launchpadLabelTone: 'labelTone',
} as const satisfies Partial<Record<SettingKey, keyof AppearanceSettings>>
const field = (k: SettingKey): k is keyof typeof appearanceFields =>
  Object.prototype.hasOwnProperty.call(appearanceFields, k)
function visibleAppearance(k: keyof typeof appearanceFields) {
  const a = currentAppearance()
  if (!a) return undefined
  const root = document.documentElement
  const css = (name: string) => root.style.getPropertyValue(name).trim()
  const hasImage =
    !!a.backgroundImage &&
    root.dataset.launchpadBackground === 'custom' &&
    css('--launchpad-background-image') === `url("${a.backgroundImage}")`
  switch (k) {
    case 'themeAccentColor':
      return css('--appearance-accent') === a.accentColor ? a.accentColor : undefined
    case 'folderMaterial':
      return root.dataset.folderMaterial === a.folderMaterial ? a.folderMaterial : undefined
    case 'selectedForegroundTone':
      return a.accentColor &&
        css('--primary-foreground') === FOREGROUND_TONE_COLOR[a.selectedForegroundTone]
        ? a.selectedForegroundTone
        : undefined
    case 'launchpadLabelTone':
      return css('--launchpad-label-color') === FOREGROUND_TONE_COLOR[a.labelTone]
        ? a.labelTone
        : undefined
    case 'launchpadBackgroundOverlay':
      return hasImage && css('--launchpad-background-overlay') === String(a.backgroundOverlay / 100)
        ? a.backgroundOverlay
        : undefined
    case 'launchpadBackgroundBlur':
      return hasImage &&
        css('--launchpad-background-blur') === `${backgroundBlurToPixels(a.backgroundBlur)}px`
        ? a.backgroundBlur
        : undefined
    case 'launchpadBackgroundSource':
      return undefined // verified together with the image
    case 'launchpadBackgroundImage':
      return typeof a.backgroundSource === 'string' &&
        (hasImage ||
          (!a.backgroundImage &&
            !css('--launchpad-background-image') &&
            !root.dataset.launchpadBackground))
        ? imageProof(a.backgroundImage, a.backgroundSource)
        : undefined
  }
}

/** Wrap W08's mainConsumers before its existing listener, never mount a second
 * responder. formal() checks both the preview and the current window lifetime. */
export function extendMainConsumers(
  base: DesktopConsumers,
  formal: () => boolean
): DesktopConsumers {
  function check() {
    if (!formal()) throw new Error('unavailable')
  }
  async function read(k: SettingKey) {
    if (field(k)) return visibleAppearance(k)
    switch (k) {
      case 'drawerModeEnabled':
      case 'showHiddenIconsEntry':
        return currentEntries()?.[k]
      case 'launchpadOpenFocusTarget':
        return openFocusPolicy()
      case 'autoExtractThemeColor':
        return automaticColorPolicy()
      case 'language': {
        const active = getCurrentLanguage()
        return document.documentElement.lang === (active === 'zh' ? 'zh-CN' : 'en')
          ? active
          : undefined
      }
      case 'windowStyle':
        return ['native-acrylic', 'native-mica'].some(s =>
          document.documentElement.classList.contains(`window-style-${s}`)
        )
          ? undefined
          : 'default'
      default:
        return base.effective(k)
    }
  }
  return {
    async effective(k) {
      check()
      const value = await read(k)
      check()
      return value
    },
    async refresh(keys) {
      await base.refresh(keys)
      check()
      const appearanceKeys = keys.filter(field)
      if (appearanceKeys.length) {
        const patch: Partial<AppearanceSettings> = {}
        for (const k of appearanceKeys) {
          const value = await peekSetting(k)
          if (value === null) throw new Error('missing')
          Object.assign(patch, { [appearanceFields[k]]: value })
        }
        check()
        const a = currentAppearance()
        if (!a) throw new Error('unavailable')
        installAppearance({ ...a, ...patch })
      }
      // Store notifications and React commits can arrive after the IPC promise.
      // Wait for the actual hook/provider, not for another copy of the preference.
      for (const k of keys) {
        if (
          ![
            'drawerModeEnabled',
            'showHiddenIconsEntry',
            'launchpadOpenFocusTarget',
            'autoExtractThemeColor',
            'language',
          ].includes(k)
        )
          continue
        const expected = await peekSetting(k)
        const deadline = Date.now() + 900
        while (expected === null || (await read(k)) !== expected) {
          check()
          if (Date.now() >= deadline) throw new Error('unavailable')
          await new Promise(resolve => setTimeout(resolve, 16))
        }
      }
      check()
    },
  }
}
