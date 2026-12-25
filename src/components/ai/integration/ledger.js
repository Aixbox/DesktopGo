// Release inventory, not an authorization source. One ID represents one action.
// This separates registry visibility, actual Assistant execution and user-only steps.
const actions = []
function add(entry, priority, test, risk, ai, cli, ids, reason = '', channel = 'internal') {
  for (const id of ids.split(' '))
    actions.push({ id, entry, priority, test, risk, ai, cli, reason, channel })
}
const local = '本人须在受信任界面执行，工具不能代签、传递文件句柄或提升授权'
const compat = 'CLI v1 未注册此操作，不转发内部接口'
const query = '只返回当前授权范围内的公开摘要'
const host = 'AI 助手 / Assistant'
const ui = (test, ids, risk = 'L0') =>
  add(host, 'P0', test, risk, '本人', '无', ids, local, 'interaction')
ui(
  'P0-02',
  'entry.background menu.icon entry.folder entry.group entry.selection choose containers destinations openResources update'
)
ui('P0-06', 'preview.measure preview.edit preview.dismiss preview.review show dismiss toggle', 'L1')
ui('P0-12', 'answer steer queue cancel revoke')
ui('P0-09', 'review confirm reopen undo', 'L2–4')
ui('P0-16', 'adopt applyClassification', 'L1')
ui('P0-17', 'remember', 'L2')
add(host, 'P0', 'P0-02', 'L0', '读取', '读取', 'assistant.selection group.query', query)
add(host, 'P0', 'P0-02', 'L0', '读取', '无', 'assistant.ask', '仅澄清，不授予写权限')
const plan = (test, ids) =>
  add('启动台 / 方案卡', 'P0', test, 'L1→L2', '确认应用', '预览并申请', ids)
plan('P0-03', 'group.create group.edit group.move group.reorder folder.rename')
plan('P0-04', 'group.delete group.merge')
plan('P0-05', 'group.sort group.plan layout.arrange folder.create')
const setting = (p, t, r, a, c, ids, why = '') => add('设置 / 启动台', p, t, r, a, c, ids, why)
setting('P0', 'P0-07', 'L2', '确认应用', '预览并申请', 'iconSize titleLineCount themeMode')
setting(
  'P0',
  'P0-07',
  'L2',
  '确认应用',
  '无',
  'iconCornerRadius iconOpacity themeAccentColor folderMaterial selectedForegroundTone autoExtractThemeColor launchpadBackgroundImage launchpadBackgroundSource launchpadBackgroundOverlay launchpadBackgroundBlur launchpadLabelTone launchpadGridViewMode dockEnabled drawerModeEnabled language launchpadOpenFocusTarget iconManagerViewMode iconContextMenuMode hideOnIconDragOut',
  compat
)
setting(
  'P0',
  'P0-07',
  'L3',
  '确认应用',
  '无',
  'windowMode windowStyle windowPersistent desktopTileEnabled',
  '系统行为单独确认；' + compat
)
setting(
  'P0',
  'P0-08',
  'L3',
  '确认应用',
  '无',
  'launchpadShortcut searchShortcut launchOnStartup fileDialogSearchEnabled',
  '系统状态须单独授权与回读；' + compat
)
setting('P1', 'RES-03', 'L3', '确认应用', '无', 'showHiddenIconsEntry', compat)
setting('P1', 'RES-03', 'L3', '本人', '无', 'hiddenIconsEntryAppearance', local)
setting(
  'P1',
  'RES-02',
  'L4',
  '本人',
  '无',
  'deleteIconSourceFile deleteNewFileSource moveDroppedFiles createFileTargetDir importedFilesDirectory',
  local
)
setting('P0', 'P0-07', 'L0', '本人', '无', 'onboardingPending', '内部标志仅支持本人重开引导')
add(
  'WebEvidence',
  'P0',
  'P0-19',
  'L0+联网授权',
  '待验证',
  '无',
  'web.lookup',
  '可选组件双摘要发布未实测'
)
add(
  'AI 设置 / WebEvidence',
  'P0',
  'P0-15',
  '独立授权',
  '本人',
  '无',
  'web.configure web.test web.verify web.approve web.stop web.clear',
  local,
  'interaction'
)
add(
  'AI 设置 / usage',
  'P0',
  'P0-20',
  'L0',
  '本人',
  '无',
  'usage.session usage.filter usage.detail',
  '本地只读统计，不传给模型',
  'interaction'
)
add(
  'AI 设置 / usage',
  'P0',
  'P0-23',
  'L2',
  '本人',
  '无',
  'usage.clear usage.budget',
  local,
  'interaction'
)
const product =
  (entry, p, t) =>
  (r, a, c, ids, why = compat) =>
    add(entry, p, t, r, a, c, ids, why)
const icon = product('图标管理 / ResourceControls', 'P1', 'RES-02')
add('IconAuditResults', 'P1', 'RES-01', 'L0', '读取', '读取', 'resources.icons.audit', query)
icon('L2', '确认应用', '无', 'entry.rename entry.icon entry.artwork')
icon('L3', '确认应用', '无', 'entry.import entry.websiteAdd entry.websiteEdit')
icon(
  'L4',
  '确认应用',
  '无',
  'entry.directory entry.arguments entry.remove',
  '本人逐项核销；' + compat
)
const category = product('CategoryDraftForm / VisibilityChooser', 'P1', 'RES-03')
category('L0', '读取', '读取', 'resources.categories.query', query)
category('L2', '确认应用', '无', 'resources.categories.plan')
category('L4', '本人', '无', 'resources.visibility.request', local)
const widget = product('启动台 / 组件', 'P1', 'RES-04')
widget('L0', '读取', '读取', 'widget.query', query)
widget(
  'L2',
  '确认应用',
  '无',
  'widget.add widget.configure widget.move widget.resize widget.delete'
)
const lib = product('布局库 / LibraryDrawer', 'P1', 'LIB-01')
lib('L0', '读取', '读取', 'library.list', query)
lib('L0', '读取', '无', 'library.compare', query + '；' + compat)
lib('L1', '预览', '无', 'library.preview', '仅预览版本；' + compat)
lib('L2', '确认应用', '无', 'library.save library.copy library.rename library.apply library.delete')
const search = product('SearchResultCard / 搜索设置', 'P1', 'APP-01')
search('L0', '读取', '无', 'search.preferences search.local', query + '；' + compat)
search('L1', '预览', '无', 'search.plan', '保存须另行确认；' + compat)
search('L2', '确认应用', '无', 'search.save')
search('L3', '本人', '无', 'search.open', local)
for (const [id, title, component, risk, why] of [
  [
    'shortcut-ranking',
    '使用启动记录优化排序',
    'ShortcutUsageSettings',
    'L3',
    '涉及本机使用习惯，搜索偏好方案无独立采集授权',
  ],
  [
    'best-match-folders',
    '最佳匹配目录',
    'BestMatchFolderSettings',
    'L3',
    '目录范围需本人选择，查询工具不接收任意路径',
  ],
  [
    'registered-apps',
    '注册应用',
    'BestMatchFolderSettings',
    'L3',
    '应用收录来源不在可写的匹配和结果偏好内',
  ],
  [
    'catalog-file-types',
    '收录的文件类型',
    'BestMatchFolderSettings',
    'L2',
    '索引范围过滤不属于临时查询或结果类型',
  ],
  [
    'auto-start-runtime',
    '自动连接运行时',
    'SearchSettingsPanel',
    'L3',
    '运行服务行为只能诊断定位，不能由搜索方案启用',
  ],
])
  add(`设置 → 搜索 → ${title} / ${component}`, 'P1', 'APP-01', risk, '待支持', '无', id, why)
add('HelpCard', 'P1', 'HELP-01', 'L0', '读取', '读取', 'help.search help.diagnose', query)
const backup = product('BackupGuide / BackupPanel', 'P1', 'OPS-01')
backup('L0', '读取', '读取', 'backup.status', query)
backup('L3', '本人', '无', 'backup.create backup.verify', local)
backup('L4', '本人', '无', 'backup.restore', local)
const models = product('ModelUpdateCard / AI 设置', 'P1', 'OPS-02')
models('L0', '读取', '无', 'product.models product.version', query + '；' + compat)
models('L0', '本人', '无', 'product.checkUpdate', local)
models(
  'L3',
  '本人',
  '无',
  'product.switchModel ai-provider ai-endpoint ai-api-key ai-protocol ai-reasoning-effort ai-custom-prompt ai-cli',
  local
)
models('L4', '本人', '无', 'product.installUpdate', local)
const skills = product('技能管理', 'P1', 'Pi Skills')
skills('L0', '读取', '读取', 'skills.search skills.load', query)
skills('L1', '预览', '无', 'skills.preview', '技能不带授权；' + compat)
skills('L2', '本人', '无', 'skills.save skills.edit skills.delete', local)
const scene = product('ScenarioManager', 'P2', 'PRO-01')
scene('L0', '读取', '读取', 'scene.list', query)
scene('L0', '读取', '无', 'scene.compare', query + '；' + compat)
scene('L1', '预览', '无', 'scene.preview', '切换须本人确认；' + compat)
scene('L2', '确认应用', '无', 'scene.save scene.copy')
scene('L2–3', '本人', '无', 'scene.switch', local)
const memory = product('PreferenceEditor', 'P2', 'MEM-01')
memory('L0', '读取', '无', 'preferences.query', query + '；' + compat)
memory(
  'L2',
  '确认应用',
  '无',
  'preferences.set preferences.infer preferences.pause preferences.resume preferences.delete preferences.undo'
)
memory('L1', '本人', '无', 'preferences.discard', local)
add(
  'AutomationManager',
  'P2',
  'AUTO-01',
  '限时独立授权',
  '本人',
  '无',
  'group suggest remind sort model web authorize dry-run pause resume revoke-rule cancel-rule history undo-rule clear',
  local
)
const visual = product('WallpaperThemeCard', 'P2', 'VIS-01')
visual('L0', '本人', '无', 'visual.local', local)
visual('L3', '本人', '无', 'visual.send', local)
visual('L1', '预览', '无', 'visual.theme', '配色建议应用另走设置确认')
add(
  '设置 → 外观预设 / AppearanceSettingsCards',
  'P0',
  'P0-07',
  'L2',
  '待支持',
  '无',
  'appearance-presets',
  '可调整单独外观字段，不能按预设身份请求整套应用'
)
add(
  '设置 / 操作记录',
  'P1',
  'HELP-01',
  'L0',
  '本人',
  '无',
  'operation-log',
  '完整操作记录只允许本人查看',
  'interaction'
)
export { actions }
