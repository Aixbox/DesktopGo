import { getCurrentLanguage } from '../../lib/i18n/language'

export const libraryMessages = {
  '分别保存分页和侧栏布局，在启动台预览并应用。':
    'Save paged and sidebar layouts separately. Preview and apply in Launchpad.',
  '给这份布局起个名字。': 'Choose a name for this layout.',
  复制为新布局: 'Copy as new layout',
  比较布局: 'Compare layouts',
  与当前布局比较: 'Compare with current layout',
  询问助手: 'Ask assistant',
  '已更改或不可用，请重新预览。': 'Changed or unavailable. Preview again.',
  '应用此预览？只更新当前模式，另一模式不变。': 'Apply this preview? Only this mode will change.',
  缺失跳过: 'Unavailable, skipped',
  新增保留: 'New, retained',
  位置或分组变化: 'Position or group changes',
  文件夹变化: 'Folder changes',
  侧栏变化: 'Sidebar changes',
  '容量变化，将按当前网格重排': 'Capacity changed; reflow to the current grid',
  未知: 'Unknown',
  '已保存布局达到上限，请先删除不需要的版本。':
    'Saved layout limit reached. Delete an unused version first.',
  新增: 'Added',
  移除: 'Removed',
  无变化: 'No change',
} as const
export function libraryText(key: keyof typeof libraryMessages) {
  return getCurrentLanguage() === 'en' ? libraryMessages[key] : key
}
