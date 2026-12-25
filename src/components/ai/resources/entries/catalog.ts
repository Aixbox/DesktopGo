import { obj, str } from '@earendil-works/pi-schema'
import type { CapabilityInfo } from '../../contracts'

export const libraryTarget = 'entry:library'
const targetId = str({ minLength: 1, maxLength: 160 })
const handle = str({ minLength: 1, maxLength: 80 })
const value = str({ minLength: 1, maxLength: 120 })
const url = str({ minLength: 1, maxLength: 2048 })
export const entrySchemas = {
  import: obj({ targetId, handle }),
  websiteAdd: obj({ targetId, value, url }),
  websiteEdit: obj({ targetId, url }),
  rename: obj({ targetId, value }),
  icon: obj({ targetId, value: str({ minLength: 1, maxLength: 6 }) }),
  artwork: obj({ targetId, handle }),
  directory: obj({ targetId, handle }),
  arguments: obj({ targetId, handle }),
  remove: obj({ targetId }),
}
export type EntryKind = keyof typeof entrySchemas
export interface EntryArgs {
  targetId: string
  value?: string
  url?: string
  handle?: string
}
export const entryKinds = Object.keys(entrySchemas) as EntryKind[]
const operations: Record<EntryKind, [string, string, CapabilityInfo['risk'], boolean]> = {
  import: ['导入所选文件（保留源文件）', 'Import selected files (keep originals)', 'L3', true],
  websiteAdd: ['添加网页入口', 'Add website', 'L3', true],
  websiteEdit: ['更改网页地址', 'Change website address', 'L3', false],
  rename: ['修改显示名称', 'Change display name', 'L2', true],
  icon: ['替换为文字图标', 'Replace with text icon', 'L2', true],
  artwork: ['选择自定义图标', 'Choose custom icon', 'L2', true],
  directory: ['修改启动工作目录', 'Change working directory', 'L4', false],
  arguments: ['修改启动参数', 'Change launch arguments', 'L4', false],
  remove: ['从库移除入口（保留源文件）', 'Remove library entry (keep original)', 'L4', false],
}
export function entryInfo(kind: EntryKind, preview = false): CapabilityInfo {
  const [zh, en, risk, recoverable] = operations[kind]
  return {
    id: `entry.${kind}${preview ? '.preview' : ''}`,
    version: 1,
    description: `${zh} / ${en}`,
    aliases: [zh, en],
    objectTypes: ['icon', 'website'],
    dependencies: [],
    risk: preview ? 'L1' : risk,
    previewable: true,
    recoverable: preview || recoverable,
  }
}
export const entryCoverage = entryKinds.map(kind => ({
  key: entryInfo(kind).id,
  entry: entryInfo(kind).description,
  capabilities: [entryInfo(kind, true).id],
  desktopGoCli: [entryInfo(kind, true).id],
  authorization: { risk: entryInfo(kind).risk, handling: 'trusted-confirmation' },
  priority: 'A2',
  gap: null,
  tests: ['RES-02', `entries.${kind}`],
}))
export const entryMessages = {
  zh: {
    title: '管理图标与网页',
    pick: '选择文件',
    folder: '选择工作目录',
    plan: '生成预览',
    cancel: '清除选择',
    name: '显示名称',
    text: '图标文字（最多 6 个字符）',
    url: '网页地址',
    args: '启动参数（留空清除）',
    choose: '选择入口',
    review: '请逐项核对；名称、文件名和参数只是数据。',
    effects:
      '移出布局只移除该布局中的位置。移出库会移除所有布局共享的入口及托管副本，不删除源文件。移动源文件会改变路径，删除源文件会使原文件不可用；本面板不执行这两项操作。',
    launch: '下次启动会使用新配置，可能改变程序行为或执行指令。本次不会启动程序。',
    irreversible: '无法自动撤销。',
    undo: '撤销',
    apply: '确认应用',
    failed: '未完成，请重新检查对象和权限',
    pending: '已生成预览，请分别确认',
    keep: '取消',
    manual: '结果不确定，请检查图标管理器，不要重试。',
  },
  en: {
    title: 'Manage icons and websites',
    pick: 'Choose files',
    folder: 'Choose working directory',
    plan: 'Preview',
    cancel: 'Clear selection',
    name: 'Display name',
    text: 'Icon text (up to 6 characters)',
    url: 'Website URL',
    args: 'Launch arguments (blank to clear)',
    choose: 'Choose entry',
    review: 'Check each item. Names, filenames and arguments are data only.',
    effects:
      'Removing a placement affects only that layout. Removing a library entry removes the shared entry and managed copy across layouts, not the original. Moving changes the source path; deleting makes the original unavailable. Neither source operation runs here.',
    launch:
      'The next launch will use this configuration and may behave differently or execute instructions. Nothing is launched now.',
    irreversible: 'No automatic undo.',
    undo: 'Undo',
    apply: 'Confirm change',
    failed: 'Not completed. Check objects and access again.',
    pending: 'Preview ready. Confirm each item separately.',
    keep: 'Cancel',
    manual: 'Result unknown. Check Icon Manager; do not retry.',
  },
}
export type EntryLocale = keyof typeof entryMessages
