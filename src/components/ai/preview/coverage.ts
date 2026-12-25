/** Host-only UI gestures, not additional public capabilities. W11 can merge
 * these rows with groupCoverage/settingsCoverage in the action inventory. */
export const previewCoverage = [
  ['entry.background', '启动台空白处', 'AI-01', 'P0-02'],
  ['entry.icon', '图标菜单', 'AI-01', 'P0-02'],
  ['entry.folder', '文件夹及固定夹菜单', 'AI-01', 'P0-02'],
  ['entry.group', '侧栏分组菜单', 'AI-01', 'P0-02'],
  ['entry.selection', '多选工具条', 'AI-01', 'P0-02'],
  ['preview.measure', '目标窗口网格测量', 'SET-03', 'P0-06'],
  ['preview.edit', '预览拖动', 'AI-03', 'P0-01'],
  ['preview.dismiss', '退出预览', 'AI-03', 'P0-06'],
  ['preview.review', '请求确认方案', 'PLAN-01', 'P0-09'],
].map(([key, entry, requirement, acceptance]) => ({
  key,
  entry,
  capabilities: [],
  desktopGoCli: [],
  priority: 'P0',
  tests: [requirement, acceptance],
  authorization: key.startsWith('entry.')
    ? { risk: 'L0', handling: 'read' }
    : { risk: 'L1', handling: 'preview-only' },
  gap: {
    zh: '本机界面手势，不向模型或命令行开放窗口事件。',
    en: 'Local UI gesture; window events are not model or CLI tools.',
  },
}))
