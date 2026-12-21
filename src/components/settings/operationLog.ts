const operations = {
  create: ['新建文件或文件夹', '已创建'],
  import: ['导入图标', '已加入图标库'],
  rename: ['重命名', '已重命名'],
  moveIn: ['移动并导入', '已移动并加入图标库'],
  hide: ['隐藏图标', '已隐藏'],
  unhide: ['取消隐藏', '已取消隐藏'],
} as const

const sources = {
  kept: '未删除源文件',
  managedRemoved: '已删除托管快捷方式，未删除源文件',
  skipped: '已跳过源文件回收',
  recycled: '源文件已移入回收站',
  recycleFailed: '源文件回收失败',
  unconfirmed: '无法确认源文件回收结果',
  missing: '源文件原本就不存在',
}

export type Operation = {
  at: number
  path: string | null
  previous: string | null
  private: boolean
} & (
  | { action: keyof typeof operations }
  | { action: 'moveOut'; saved: boolean }
  | { action: 'delete'; saved: boolean; source: keyof typeof sources }
)

export function describeOperation(entry: Operation, t: (message: string) => string) {
  if (entry.action === 'delete') {
    const library = t(entry.saved ? '已移出图标库' : '移出图标库失败')
    return {
      label: t('删除图标'),
      result: [library, t(sources[entry.source])].join(' · '),
      warning: !entry.saved || ['recycleFailed', 'unconfirmed'].includes(entry.source),
    }
  }
  if (entry.action === 'moveOut') {
    return {
      label: t('拖出文件'),
      result: t(entry.saved ? '已移动并移出图标库' : '已移动，移出图标库失败'),
      warning: !entry.saved,
    }
  }
  const [label, result] = operations[entry.action]
  return { label: t(label), result: t(result), warning: false }
}
