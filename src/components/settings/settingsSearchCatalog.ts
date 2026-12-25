import type { AppLanguage } from '@/types'

export type SettingsNavKey =
  | 'settings'
  | 'search'
  | 'iconManager'
  | 'layoutLibrary'
  | 'operationLog'
  | 'backup'
  | 'ai'
  | 'update'
  | 'about'

export interface SettingsSearchSetting {
  id: string
  label: string
  englishLabel: string
  keywords: readonly string[]
  fallbackId?: string
}

export interface SettingsSearchSection {
  key: SettingsNavKey
  label: string
  englishLabel: string
  settings: readonly SettingsSearchSetting[]
}

export const SETTINGS_SEARCH_CATALOG: readonly SettingsSearchSection[] = [
  {
    key: 'settings',
    label: '设置',
    englishLabel: 'Settings',
    settings: [
      {
        id: 'reopen-onboarding',
        label: '重新打开引导页',
        englishLabel: 'Reopen setup guide',
        keywords: ['启动引导', '新手引导', '首次启动', '欢迎页', 'onboarding', 'first run'],
      },
      {
        id: 'language',
        label: '界面语言',
        englishLabel: 'Language',
        keywords: ['中文', 'English', '系统', '语言', 'locale'],
      },
      {
        id: 'appearance-presets',
        label: '外观预设',
        englishLabel: 'Appearance presets',
        keywords: [
          '原有外观',
          '纯净浅色',
          '纯净深色',
          '青苹果',
          '海岸薄雾',
          '星夜篝火',
          '主题预设',
          'themes',
        ],
      },
      {
        id: 'theme-mode',
        label: '主题模式',
        englishLabel: 'Theme',
        keywords: ['深色', '浅色', 'dark', 'light', '明暗'],
      },
      {
        id: 'icon-size',
        label: '图标大小',
        englishLabel: 'Icon size',
        keywords: ['大图标', '中图标', '小图标', '尺寸', 'size'],
      },
      {
        id: 'icon-corner-radius',
        label: '图标圆角',
        englishLabel: 'Icon corner radius',
        keywords: ['圆角', '缩略图', 'corner'],
      },
      {
        id: 'icon-opacity',
        label: '图标不透明度',
        englishLabel: 'Icon opacity',
        keywords: ['透明度', 'alpha', 'opacity'],
      },
      {
        id: 'window-mode',
        label: '窗口大小',
        englishLabel: 'Window size',
        keywords: ['全屏', '大窗口', '中窗口', '分辨率'],
      },
      {
        id: 'title-lines',
        label: '标题行数',
        englishLabel: 'Title lines',
        keywords: ['单行', '双行', '文字'],
      },
      {
        id: 'dock-enabled',
        label: '显示 Dock 栏',
        englishLabel: 'Show Dock',
        keywords: ['底栏', '任务栏', '停靠栏', 'dock'],
      },
      {
        id: 'drawer-mode',
        label: '抽屉模式',
        englishLabel: 'Drawer mode',
        keywords: ['字母索引', '全部图标', 'alphabetical', 'A-Z'],
      },
      {
        id: 'window-persistent',
        label: '窗口常驻',
        englishLabel: 'Keep window open',
        keywords: ['自动隐藏', '隐藏窗口', '置顶', 'persistent'],
      },
      {
        id: 'desktop-tile',
        label: '桌面磁贴',
        englishLabel: 'Desktop tile',
        keywords: ['桌面层', '显示桌面', 'alt tab', '置底'],
      },
      {
        id: 'move-dropped-files',
        label: '拖入时移动源文件',
        englishLabel: 'Move dropped files',
        keywords: ['拖放', '拖出', '导入', '文件移动', '原文件', '微信', 'QQ'],
      },
      {
        id: 'hide-on-icon-drag-out',
        label: '拖出图标时关闭启动台',
        englishLabel: 'Hide launchpad when dragging icons out',
        keywords: ['拖出', '隐藏窗口', '关闭窗口', '收起', 'drag out'],
      },
      {
        id: 'import-folder',
        label: '选择导入文件夹',
        englishLabel: 'Import folder',
        keywords: ['拖入', '文件夹位置', 'directory'],
      },
      {
        id: 'launch-on-startup',
        label: '开机自启',
        englishLabel: 'Launch on startup',
        keywords: ['登录', '自动启动', 'Windows', 'startup'],
      },
      {
        id: 'file-dialog-search',
        label: '标准文件对话框伴随搜索',
        englishLabel: 'File dialog companion search',
        keywords: ['另存为', '选择文件夹', '打开文件', 'file dialog', 'companion'],
      },
      {
        id: 'launchpad-shortcut',
        label: '启动台快捷键',
        englishLabel: 'Launchpad shortcut',
        keywords: ['热键', '快捷方式', 'ctrl space', '唤起', 'hotkey'],
      },
      {
        id: 'search-shortcut',
        label: '独立搜索框快捷键',
        englishLabel: 'Standalone search shortcut',
        keywords: ['搜索快捷键', '热键', 'alt space', 'search window', 'hotkey'],
      },
      {
        id: 'launchpad-open-focus',
        label: '打开启动台时默认焦点',
        englishLabel: 'Default focus when opening Launchpad',
        keywords: ['搜索栏', '输入焦点', '光标', 'focus'],
      },
      {
        id: 'accent-color',
        label: '主题色',
        englishLabel: 'Accent color',
        keywords: ['强调色', '颜色', 'color'],
      },
      {
        id: 'selected-foreground-tone',
        label: '选中态前景色',
        englishLabel: 'Selected foreground',
        keywords: ['开关颜色', '文字颜色', 'foreground'],
      },
      {
        id: 'folder-material',
        label: '启动台材质',
        englishLabel: 'Launchpad material',
        keywords: [
          '柔雾',
          '玻璃',
          '模糊',
          '背景材质',
          '侧栏分组',
          'frost',
          'glass',
          'sidebar groups',
        ],
      },
      {
        id: 'custom-background',
        label: '自定义背景',
        englishLabel: 'Custom background',
        keywords: ['壁纸', '图片', '背景图', 'wallpaper'],
      },
      {
        id: 'background-overlay',
        label: '蒙版浓度',
        englishLabel: 'Overlay strength',
        keywords: ['底色', '遮罩', '背景', '透明'],
      },
      {
        id: 'background-blur',
        label: '背景模糊',
        englishLabel: 'Background blur',
        keywords: ['壁纸', '模糊', 'blur'],
      },
      {
        id: 'label-tone',
        label: '图标标题颜色',
        englishLabel: 'Icon label color',
        keywords: ['文字颜色', '白色', '黑色'],
      },
      {
        id: 'auto-extract-accent',
        label: '自动提取主题色',
        englishLabel: 'Extract accent color automatically',
        keywords: ['壁纸取色', '自动颜色', '背景色'],
      },
    ],
  },
  {
    key: 'search',
    label: '搜索',
    englishLabel: 'Search',
    settings: [
      {
        id: 'live-search',
        label: '实时搜索',
        englishLabel: 'Search as you type',
        keywords: ['输入即搜', '回车搜索', 'live'],
      },
      {
        id: 'auto-select-first',
        label: '自动选中首个结果',
        englishLabel: 'Select first result automatically',
        keywords: ['默认选中', '焦点', 'first result'],
      },
      {
        id: 'open-on-enter',
        label: '回车打开结果',
        englishLabel: 'Open result on Enter',
        keywords: ['键盘', '确认', 'enter'],
      },
      {
        id: 'open-on-double-click',
        label: '双击打开结果',
        englishLabel: 'Open result on double-click',
        keywords: ['鼠标', '单击', '双击', 'single click'],
      },
      {
        id: 'debounce',
        label: '防抖时间',
        englishLabel: 'Debounce time',
        keywords: ['毫秒', '搜索延迟', 'debounce'],
      },
      {
        id: 'default-filter',
        label: '默认筛选器',
        englishLabel: 'Default filter',
        keywords: ['文件类型', '应用', '文件夹', '筛选'],
      },
      {
        id: 'default-sort',
        label: '默认排序',
        englishLabel: 'Default sort order',
        keywords: ['排序方式', '名称', '时间', 'relevance'],
      },
      {
        id: 'max-results',
        label: '每页最大结果数',
        englishLabel: 'Maximum results per page',
        keywords: ['条数', '数量', '分页', 'limit'],
      },
      {
        id: 'remember-filter',
        label: '记住上次筛选器',
        englishLabel: 'Remember last filter',
        keywords: ['保存筛选', '恢复筛选'],
      },
      {
        id: 'shortcut-ranking',
        label: '使用启动记录优化排序',
        englishLabel: 'Use launch history to improve ranking',
        keywords: ['快捷入口', '使用频率', '最近打开', 'history'],
      },
      {
        id: 'best-match-folders',
        label: '最佳匹配目录',
        englishLabel: 'Best-match folders',
        keywords: ['目录', '路径', '开始菜单', '桌面', '快速启动'],
      },
      {
        id: 'registered-apps',
        label: '注册应用',
        englishLabel: 'Registered apps',
        keywords: ['应用程序', '商店应用', 'UWP', 'MSIX'],
      },
      {
        id: 'catalog-file-types',
        label: '收录的文件类型',
        englishLabel: 'Indexed file types',
        keywords: ['扩展名', '文件筛选', '全部文件'],
      },
      {
        id: 'match-path',
        label: '匹配路径',
        englishLabel: 'Match paths',
        keywords: ['完整路径', '目录匹配'],
      },
      {
        id: 'match-case',
        label: '区分大小写',
        englishLabel: 'Case-sensitive matching',
        keywords: ['大小写'],
      },
      {
        id: 'regex',
        label: '正则表达式',
        englishLabel: 'Regular expressions',
        keywords: ['regex', '高级搜索'],
      },
      {
        id: 'whole-word',
        label: '全字匹配',
        englishLabel: 'Match whole words',
        keywords: ['完整单词'],
      },
      {
        id: 'auto-start-runtime',
        label: '自动连接运行时',
        englishLabel: 'Connect to search runtime automatically',
        keywords: ['Everything', '服务', '后台'],
      },
    ],
  },
  {
    key: 'iconManager',
    label: '图标库',
    englishLabel: 'Icon Library',
    settings: [
      {
        id: 'hidden-icons',
        label: '隐藏图标',
        englishLabel: 'Hidden icons',
        keywords: ['隐藏密码', '密码', '解锁', '恢复图标', 'password', 'unlock'],
      },
      {
        id: 'delete-source-files',
        fallbackId: 'delete-source-files-control',
        label: '删除图标时同时删除源文件',
        englishLabel: 'Delete source files with icons',
        keywords: ['回收站', '移除图标', '源文件'],
      },
      {
        id: 'delete-new-file-source',
        fallbackId: 'delete-new-file-source-control',
        label: '仅“新建”创建的图标：删除时同时删除源文件',
        englishLabel: 'Delete the source file for icons created from New',
        keywords: ['新建', '图标文件', '回收站'],
      },
      {
        id: 'new-file-save-path',
        label: '新建文件保存路径',
        englishLabel: 'New file save location',
        keywords: ['新建文件', '默认目录', '桌面', 'path'],
      },
    ],
  },
  {
    key: 'ai',
    label: 'AI 助手',
    englishLabel: 'AI Assistant',
    settings: [
      {
        id: 'ai-usage',
        label: '用量统计',
        englishLabel: 'Usage statistics',
        keywords: ['用量', 'Token', '费用', '请求次数', '月度提醒', 'cost', 'requests', 'budget'],
      },
      {
        id: 'ai-web',
        label: '联网辅助分类',
        englishLabel: 'Web-assisted classification',
        keywords: ['联网', '检索缓存', '搜索授权', 'Exa', 'web search', 'search cache'],
      },
      {
        id: 'ai-cli',
        label: '安装 CLI',
        englishLabel: 'Install DesktopGo CLI',
        keywords: ['命令行', '终端', 'Agent', 'PATH', 'desktopgo-cli', '复制提示词', 'copy prompt'],
      },
      {
        id: 'ai-provider',
        fallbackId: 'ai-provider-control',
        label: '模型接入配置（预设或自定义）',
        englishLabel: 'Model connection (preset or custom)',
        keywords: [
          'OpenAI',
          'Anthropic',
          'Claude',
          'DeepSeek',
          '深度求索',
          '模型',
          '自定义服务商',
          '自定义供应商',
          '模型供应商',
          '模型服务商',
          '兼容接口',
          'Custom provider',
          'Compatible API',
          'OpenAI compatible',
        ],
      },
      {
        id: 'ai-endpoint',
        label: '接口地址（Base URL）',
        englishLabel: 'Endpoint (Base URL)',
        keywords: ['API', '网址', '网关', 'URL'],
      },
      {
        id: 'ai-api-key',
        label: 'API Key',
        englishLabel: 'API Key',
        keywords: ['密钥', 'token', 'secret'],
      },
      {
        id: 'ai-protocol',
        fallbackId: 'ai-provider-control',
        label: '请求协议',
        englishLabel: 'Request protocol',
        keywords: [
          'OpenAI 请求协议',
          'OpenAI request protocol',
          'Responses API',
          'Chat Completions',
          'Anthropic Messages',
          '接口',
        ],
      },
      {
        id: 'ai-reasoning-effort',
        label: '思考程度',
        englishLabel: 'Reasoning effort',
        keywords: ['推理', '模型能力'],
      },
      {
        id: 'ai-model',
        label: '模型名称',
        englishLabel: 'Model name',
        keywords: [
          'GPT',
          'Claude',
          'deepseek-flash',
          'deepseek-v4-pro',
          '模型 id',
          '获取模型',
          '切换模型',
          '添加模型',
          'fetch models',
        ],
      },
      {
        id: 'ai-custom-prompt',
        label: '自定义分类提示词',
        englishLabel: 'Custom classification prompt',
        keywords: ['分类规则', '文件夹', '指令', '系统提示词', 'system prompt'],
      },
      {
        id: 'ai-category-knowledge',
        label: '图标分类知识库',
        englishLabel: 'Icon category knowledge base',
        keywords: ['分类', '应用整理', '映射'],
      },
    ],
  },
  {
    key: 'layoutLibrary',
    label: '布局库',
    englishLabel: 'Layout library',
    settings: [
      {
        id: 'saved-layouts',
        label: '已保存布局',
        englishLabel: 'Saved layouts',
        keywords: ['保存', '载入', '预设'],
      },
      {
        id: 'layout-history',
        label: '历史布局',
        englishLabel: 'Layout history',
        keywords: ['撤销', '历史记录', '恢复布局'],
      },
    ],
  },
  {
    key: 'backup',
    label: '备份与恢复',
    englishLabel: 'Backup and restore',
    settings: [
      {
        id: 'backup-create',
        label: '创建完整备份',
        englishLabel: 'Create full backup',
        keywords: ['升级前', '导出', '数据备份', '压缩包', '用户数据', 'export', 'backup', 'zip'],
      },
      {
        id: 'backup-restore',
        label: '从备份恢复',
        englishLabel: 'Restore from backup',
        keywords: ['还原', '找回布局', '恢复备份', '1.0.9', 'zip', 'recover', 'restore'],
      },
    ],
  },
  {
    key: 'operationLog',
    label: '操作日志',
    englishLabel: 'Operation log',
    settings: [
      {
        id: 'operation-log',
        label: '文件和图标操作记录',
        englishLabel: 'File and icon history',
        keywords: [
          '删除文件',
          '回收站',
          '删除记录',
          '操作历史',
          '清空日志',
          'delete',
          'recycle bin',
          'activity log',
        ],
      },
    ],
  },
  {
    key: 'update',
    label: '更新',
    englishLabel: 'Updates',
    settings: [
      {
        id: 'app-update',
        label: '应用更新',
        englishLabel: 'App updates',
        keywords: ['版本', '升级', '下载', '安装'],
      },
    ],
  },
  {
    key: 'about',
    label: '关于',
    englishLabel: 'About',
    settings: [
      {
        id: 'app-information',
        label: '关于 DesktopGo',
        englishLabel: 'About DesktopGo',
        keywords: ['版本号', '诊断', '支持', '许可证'],
      },
    ],
  },
]

export interface SettingsSearchResult {
  navKey: SettingsNavKey
  sectionLabel: string
  sectionEnglishLabel: string
  setting: SettingsSearchSetting
}

export function findSettingsSearchResults(
  query: string,
  language: AppLanguage,
  limit = 8
): SettingsSearchResult[] {
  const normalizedQuery = query.trim().toLocaleLowerCase(language === 'zh' ? 'zh-CN' : 'en-US')
  if (!normalizedQuery) return []

  const matches: Array<SettingsSearchResult & { score: number }> = []
  SETTINGS_SEARCH_CATALOG.forEach(section => {
    section.settings.forEach(setting => {
      const fields = [
        setting.label,
        setting.englishLabel,
        section.label,
        section.englishLabel,
        ...setting.keywords,
      ]
      const normalizedFields = fields.map(field => field.toLocaleLowerCase('en-US'))
      const score = Math.max(
        ...normalizedFields.map(field =>
          field.includes(normalizedQuery)
            ? (field.startsWith(normalizedQuery) ? 100 : 70) - field.length / 1000
            : 0
        )
      )
      if (score > 0) {
        matches.push({
          navKey: section.key,
          sectionLabel: section.label,
          sectionEnglishLabel: section.englishLabel,
          setting,
          score,
        })
      }
    })
  })

  return matches
    .sort(
      (left, right) =>
        right.score - left.score || left.setting.label.localeCompare(right.setting.label)
    )
    .slice(0, Math.max(0, limit))
    .map(({ score: _score, ...result }) => result)
}
