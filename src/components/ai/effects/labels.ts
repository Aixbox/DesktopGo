import type { SettingKey } from '../contracts/index'

/** Optional W08/B2 detail under the effective status, not a claim of execution. */
export const consumerTiming = {
  launchpadOpenFocusTarget: {
    zh: '下次打开启动台时使用；不会立即抢占焦点。',
    en: 'Used next time Launchpad opens. Focus is not changed now.',
  },
  hideOnIconDragOut: {
    zh: '下次从启动台拖出图标时使用；不会启动拖动。',
    en: 'Used on the next icon drag out. No drag is started.',
  },
  iconManagerViewMode: {
    zh: '请打开设置中的图标库，完成当前编辑并保持面板打开，再检查列表或网格视图。',
    en: 'Open the icon library in Settings, finish any edits and keep the panel open to verify the list or grid view.',
  },
  autoExtractThemeColor: {
    zh: '更换壁纸时使用；没有可提取的颜色时保留当前主题色。',
    en: 'Used when changing wallpaper. If extraction is unavailable the accent is preserved.',
  },
  selectedForegroundTone: {
    zh: '仅在设置了主题色时生效。',
    en: 'Requires an active accent color.',
  },
  launchpadBackgroundBlur: { zh: '仅在显示壁纸时生效。', en: 'Requires a displayed wallpaper.' },
  launchpadBackgroundOverlay: { zh: '仅在显示壁纸时生效。', en: 'Requires a displayed wallpaper.' },
  showHiddenIconsEntry: {
    zh: '仅更改入口，不授权查看隐藏内容。',
    en: 'Changes the entry only. Does not grant access to hidden content.',
  },
} satisfies Partial<Record<SettingKey, { zh: string; en: string }>>

export const recoveryLabels = {
  zh: {
    warning: '快捷键未能全部生效，请检查当前绑定。',
    saved: '配置',
    active: '当前绑定',
    none: '未注册',
    unknown: '未知',
    open: '打开快捷键设置',
    fallback: '请右键单击托盘中的 DesktopGo 图标，打开设置。',
  },
  en: {
    warning: 'Some shortcuts were not applied. Check the current bindings.',
    saved: 'Saved',
    active: 'Active',
    none: 'Not registered',
    unknown: 'Unknown',
    open: 'Open shortcut settings',
    fallback: 'Right-click the DesktopGo tray icon and open Settings.',
  },
}
