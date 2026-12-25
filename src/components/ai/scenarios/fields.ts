import type { SettingKey } from '../contracts/index'

export const appearanceKeys = [
  'iconSize',
  'iconCornerRadius',
  'iconOpacity',
  'titleLineCount',
  'themeMode',
  'themeAccentColor',
  'folderMaterial',
  'selectedForegroundTone',
  'autoExtractThemeColor',
  'launchpadBackgroundImage',
  'launchpadBackgroundSource',
  'launchpadBackgroundOverlay',
  'launchpadBackgroundBlur',
  'launchpadLabelTone',
] as const
export const windowKeys = ['windowMode', 'windowPersistent', 'desktopTileEnabled'] as const
export const layoutKeys = ['dockEnabled', 'drawerModeEnabled'] as const
export const scenarioKeys = [
  ...appearanceKeys,
  ...windowKeys,
  ...layoutKeys,
] as const satisfies readonly SettingKey[]
