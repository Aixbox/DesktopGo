import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { getStore } from '@tauri-apps/plugin-store'
import { getShortcutStatus, type ShortcutKey } from '@/lib/launchpadShortcut'
import { getSearchRuntimeStatus } from '@/lib/search/api'
import { storePath } from '@/lib/storePath'
import type { SettingValueMap } from '@/lib/settingsStore'
import type { AppLanguage } from '@/types'
import { bundledVersion, normalizeHelpVersion, searchBundledHelp } from './knowledge'

const targets = {
  companion: { settingId: 'file-dialog-search', tab: 'settings', query: '伴随搜索' },
  launchpadShortcut: { settingId: 'launchpad-shortcut', tab: 'settings', query: '启动台快捷键' },
  searchShortcut: { settingId: 'search-shortcut', tab: 'settings', query: '独立搜索框快捷键' },
  service: { settingId: 'auto-start-runtime', tab: 'search', query: 'Everything' },
} as const
export type HelpTopic = keyof typeof targets
export type DiagnosisRequest = { topic: HelpTopic; language: AppLanguage }

type DiagnosticKey = keyof Pick<SettingValueMap, ShortcutKey | 'fileDialogSearchEnabled'>
// getSetting may lazily migrate/write the store. Only inspect the already-open
// instance and the requested key; absent store is not evidence of a default.
const desktop = {
  version: getVersion,
  async setting(key: DiagnosticKey) {
    const store = await getStore(storePath('settings.json'))
    if (!store) throw new Error('store_unavailable')
    const value = await store.get<unknown>(key)
    if (key === 'fileDialogSearchEnabled') return typeof value === 'boolean' && value
    if (typeof value === 'string' && value.trim()) return value
    const defaults = globalThis.window?.__DESKTOPGO_DEFAULTS__
    return key === 'launchpadShortcut'
      ? (defaults?.shortcut ?? 'Ctrl+Space')
      : (defaults?.searchShortcut ?? 'Ctrl+Ctrl')
  },
  shortcut: getShortcutStatus,
  runtime: getSearchRuntimeStatus,
  session: () =>
    invoke<{ kind: 'open' | 'save' | 'folder' } | null>('get_file_dialog_search_session'),
}
export type HelpReaders = typeof desktop

async function read<T>(probe: () => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      probe(),
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), 3000)
      }),
    ])
  } catch {
    // Native error messages may contain paths, identifiers or log text.
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

export async function diagnoseHelp(request: DiagnosisRequest, readers: HelpReaders = desktop) {
  if (
    !request ||
    Object.keys(request).some(key => key !== 'topic' && key !== 'language') ||
    typeof request.topic !== 'string' ||
    !Object.prototype.hasOwnProperty.call(targets, request.topic) ||
    (request.language !== 'en' && request.language !== 'zh')
  )
    throw new TypeError('invalid_diagnosis')
  const { topic, language } = request
  const t = (zh: string, en: string) => (language === 'zh' ? zh : en)
  const facts: string[] = []
  const unknown: string[] = []
  const hypotheses: string[] = []
  const suggestions: string[] = []
  const shortcut = topic === 'launchpadShortcut' || topic === 'searchShortcut'
  const [app, setting, registration, session, runtime] = await Promise.all([
    read(readers.version),
    topic === 'service'
      ? undefined
      : read(() => readers.setting(shortcut ? topic : 'fileDialogSearchEnabled')),
    shortcut ? read(() => readers.shortcut(topic)) : undefined,
    topic === 'companion' ? read(readers.session) : undefined,
    shortcut ? undefined : read(readers.runtime),
  ])
  const version = normalizeHelpVersion(app)
  if (!version)
    unknown.push(t('无法确认应用版本，未引用帮助资料。', 'App version unknown; no help cited.'))
  if (topic === 'companion') {
    if (typeof setting !== 'boolean')
      unknown.push(t('无法读取伴随搜索设置。', 'Companion preference unknown.'))
    else if (setting)
      facts.push(t('伴随搜索设置已开启。', 'Companion search is enabled in settings.'))
    else {
      facts.push(t('伴随搜索设置已关闭。', 'Companion search is disabled in settings.'))
      suggestions.push(
        t(
          '如需使用，请在常规设置中开启标准文件对话框伴随搜索。',
          'To use it, enable file dialog companion search in General settings.'
        )
      )
    }
    if (session === null) {
      facts.push(t('检查时没有活动的伴随搜索会话。', 'No active companion session at check time.'))
      if (setting === true)
        hypotheses.push(
          t(
            '当前窗口可能不是受支持的标准 Windows 文件对话框。',
            'The window may not be a supported standard Windows file dialog.'
          )
        )
    } else if (session && ['open', 'save', 'folder'].includes(session.kind)) {
      facts.push(
        t('检查时存在活动的伴随搜索会话。', 'A companion session was active at check time.')
      )
    } else unknown.push(t('无法确认伴随搜索会话状态。', 'Companion session status unknown.'))
    unknown.push(
      t(
        '会话快照不能证明此前窗口是否可见。',
        'The snapshot does not establish earlier window visibility.'
      )
    )
    if (setting !== false)
      suggestions.push(
        t('请用标准“打开”或“另存为”窗口复查。', 'Retest with a standard Open or Save As dialog.')
      )
  }
  if (!shortcut) {
    switch (runtime?.state) {
      case 'installed_ready':
        facts.push(t('文件搜索服务已就绪。', 'File search service is ready.'))
        break
      case 'initializing':
        facts.push(t('文件搜索服务正在初始化。', 'File search service is initializing.'))
        break
      case 'not_installed':
        facts.push(
          t(
            '运行时报告未安装搜索服务。',
            'Runtime reports that the search service is not installed.'
          )
        )
        break
      case 'unavailable':
        facts.push(t('文件搜索服务当前不可用。', 'File search service is unavailable.'))
        break
      default:
        unknown.push(t('无法确认文件搜索服务状态。', 'File search service status unknown.'))
    }
    if (runtime?.state !== 'installed_ready') {
      suggestions.push(
        t(
          '检查 Everything 是否运行及搜索设置中的自动连接选项。',
          'Check Everything and the automatic connection option in Search settings.'
        )
      )
      if (topic === 'companion')
        unknown.push(
          t(
            '搜索服务状态不能单独解释窗口未出现。',
            'Service status alone cannot explain a missing window.'
          )
        )
    }
  } else {
    if (typeof setting !== 'string')
      unknown.push(t('无法确认配置的快捷键。', 'Configured shortcut unknown.'))
    if (registration?.active === null) facts.push(t('当前无生效快捷键。', 'No shortcut is active.'))
    else if (typeof registration?.active === 'string' && registration.active.trim()) {
      facts.push(t('当前有生效快捷键。', 'A shortcut is active.'))
      if (typeof setting === 'string')
        facts.push(
          setting === registration.active
            ? t('生效值与设置一致。', 'The active shortcut matches settings.')
            : t('生效值与设置不同。', 'The active shortcut differs from settings.')
        )
    } else unknown.push(t('无法确认快捷键注册状态。', 'Shortcut registration status unknown.'))
    if (Array.isArray(registration?.unavailable) && registration.unavailable.length) {
      facts.push(
        t('注册记录中有不可用的组合键。', 'The registration record lists unavailable combinations.')
      )
      hypotheses.push(
        t('组合键可能已被其他应用占用。', 'Another app may be using the combination.')
      )
    }
    suggestions.push(
      t(
        '对照设置中显示的生效快捷键，必要时选择其他组合。',
        'Check the active shortcut in settings and choose another combination if necessary.'
      )
    )
  }
  const { settingId, tab, query } = targets[topic]
  const evidence = version ? searchBundledHelp({ version, language, query }) : null
  if (version && !evidence?.citations.length)
    unknown.push(t('没有匹配此版本的帮助依据。', 'No matching evidence for this version.'))
  return {
    topic,
    version,
    checkedAt: Date.now(),
    facts,
    unknown,
    hypotheses,
    suggestions,
    settings: version === bundledVersion ? { tab, settingId } : null,
    evidence,
  }
}
