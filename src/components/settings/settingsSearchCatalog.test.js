import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { runInNewContext } from 'node:vm'

const moduleSources = new Map([
  [
    'settingsSearchCatalog.ts',
    await readFile(new URL('./settingsSearchCatalog.ts', import.meta.url), 'utf8'),
  ],
  [
    'settingsSearchInteraction.ts',
    await readFile(new URL('./settingsSearchInteraction.ts', import.meta.url), 'utf8'),
  ],
])
const moduleCache = new Map()
function loadModule(fileName) {
  if (moduleCache.has(fileName)) return moduleCache.get(fileName)
  const source = moduleSources.get(fileName)
  assert.ok(source, `Missing in-memory module: ${fileName}`)
  const exports = {}
  const localRequire = specifier => {
    assert.equal(specifier, './settingsSearchCatalog')
    return loadModule('settingsSearchCatalog.ts')
  }
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText,
    { exports, require: localRequire }
  )
  moduleCache.set(fileName, exports)
  return exports
}

const { findSettingsSearchResults, SETTINGS_SEARCH_CATALOG } = loadModule(
  'settingsSearchCatalog.ts'
)
const { getSettingsSearchKeyAction } = loadModule('settingsSearchInteraction.ts')
const readSource = relativePath =>
  readFile(new URL(relativePath, import.meta.url), { encoding: 'utf-8' })

test('settings search returns localized labels, owning pages, and stable targets', async () => {
  assert.equal(findSettingsSearchResults('引导', 'zh')[0]?.setting.id, 'reopen-onboarding')
  assert.equal(findSettingsSearchResults('onboarding', 'en')[0]?.setting.id, 'reopen-onboarding')
  assert.equal(findSettingsSearchResults('启动台快捷键', 'zh')[0]?.setting.id, 'launchpad-shortcut')
  assert.equal(findSettingsSearchResults('独立搜索框', 'zh')[0]?.setting.id, 'search-shortcut')
  assert.equal(findSettingsSearchResults('search window', 'en')[0]?.setting.id, 'search-shortcut')
  const chineseMatch = findSettingsSearchResults('圆角', 'zh')
  assert.equal(chineseMatch[0]?.setting.id, 'icon-corner-radius')
  assert.equal(chineseMatch[0]?.navKey, 'settings')
  assert.equal(findSettingsSearchResults('opacity', 'en')[0]?.setting.id, 'icon-opacity')
  assert.equal(findSettingsSearchResults('抽屉模式', 'zh')[0]?.setting.id, 'drawer-mode')
  assert.equal(findSettingsSearchResults('drawer', 'en')[0]?.setting.id, 'drawer-mode')
  assert.equal(findSettingsSearchResults('侧栏分组', 'zh')[0]?.setting.id, 'folder-material')
  assert.equal(findSettingsSearchResults('Sidebar groups', 'en')[0]?.setting.id, 'folder-material')
  assert.equal(findSettingsSearchResults('星夜篝火', 'zh')[0]?.setting.id, 'appearance-presets')
  assert.equal(findSettingsSearchResults('presets', 'en')[0]?.setting.id, 'appearance-presets')
  assert.equal(findSettingsSearchResults('CLI', 'zh')[0]?.setting.id, 'ai-cli')
  assert.equal(findSettingsSearchResults('复制提示词', 'zh')[0]?.setting.id, 'ai-cli')
  assert.equal(findSettingsSearchResults('获取模型', 'zh')[0]?.setting.id, 'ai-model')
  assert.equal(findSettingsSearchResults('deepseek', 'en')[0]?.setting.id, 'ai-provider')
  assert.equal(findSettingsSearchResults('深度求索', 'zh')[0]?.setting.id, 'ai-provider')
  for (const query of [
    '自定义供应商',
    '自定义服务商',
    '兼容接口',
    'custom provider',
    'compatible API',
  ]) {
    assert.equal(findSettingsSearchResults(query, 'zh')[0]?.setting.id, 'ai-provider')
  }
  assert.equal(findSettingsSearchResults('Anthropic Messages', 'en')[0]?.setting.id, 'ai-protocol')
  assert.equal(findSettingsSearchResults('隐藏密码', 'zh')[0]?.setting.id, 'hidden-icons')
  assert.equal(findSettingsSearchResults('操作日志', 'zh')[0]?.navKey, 'operationLog')
  assert.equal(findSettingsSearchResults('创建完整备份', 'zh')[0]?.navKey, 'backup')
  assert.equal(
    findSettingsSearchResults('restore from backup', 'en')[0]?.setting.id,
    'backup-restore'
  )
  assert.equal(findSettingsSearchResults('删除记录', 'zh')[0]?.setting.id, 'operation-log')
  assert.equal(findSettingsSearchResults('recycle bin', 'en')[0]?.navKey, 'operationLog')

  const catalogIds = SETTINGS_SEARCH_CATALOG.flatMap(section =>
    section.settings.map(setting => setting.id)
  )
  assert.equal(new Set(catalogIds).size, catalogIds.length, 'setting target IDs must be unique')

  const sourcePaths = [
    '../../components/Settings.tsx',
    '../ui/setting-components.tsx',
    './GeneralSettingsPanel.tsx',
    './AppearanceSettingsCards.tsx',
    './ImportedFilesSettings.tsx',
    '../../components/search/SearchSettingsPanel.tsx',
    '../../components/search/BestMatchFolderSettings.tsx',
    '../../components/search/ShortcutUsageSettings.tsx',
    './IconManagerPanel.tsx',
    './HiddenIconSettings.tsx',
    './AiSettingsPanel.tsx',
    './AiModelField.tsx',
    './CliInstallCard.tsx',
    './LayoutLibraryPanel.tsx',
    './OperationLogPanel.tsx',
    './BackupPanel.tsx',
    './UpdatePanel.tsx',
    './AboutPanel.tsx',
  ]
  const sources = await Promise.all(sourcePaths.map(readSource))
  const combinedSource = sources.join('\n')
  for (const setting of SETTINGS_SEARCH_CATALOG.flatMap(section => section.settings)) {
    const matches = new RegExp(
      `data-setting-id=["']${setting.id}["']|settingId=["']${setting.id}["']`
    ).test(combinedSource)
    const usesFallback =
      setting.fallbackId &&
      new RegExp(
        `data-setting-id=["']${setting.fallbackId}["']|settingId=["']${setting.fallbackId}["']`
      ).test(combinedSource)
    assert.ok(matches || usesFallback, setting.id)
  }
})

test('settings search supports English page and keyword matches and has an empty state', () => {
  const englishMatch = findSettingsSearchResults('api key', 'en')
  assert.equal(englishMatch[0]?.setting.id, 'ai-api-key')
  assert.equal(englishMatch[0]?.navKey, 'ai')
  assert.equal(findSettingsSearchResults('no matching setting', 'en').length, 0)
  assert.equal(findSettingsSearchResults('   ', 'zh').length, 0)
})

test('settings search keyboard selection wraps, chooses, and dismisses', () => {
  assert.deepEqual(
    { ...getSettingsSearchKeyAction({ key: 'ArrowUp', activeIndex: 0, resultCount: 3 }) },
    { action: 'move', activeIndex: 2 }
  )
  assert.deepEqual(
    { ...getSettingsSearchKeyAction({ key: 'ArrowDown', activeIndex: 2, resultCount: 3 }) },
    { action: 'move', activeIndex: 0 }
  )
  assert.equal(
    getSettingsSearchKeyAction({ key: 'Enter', activeIndex: 0, resultCount: 0 }).action,
    null
  )
  assert.equal(
    getSettingsSearchKeyAction({ key: 'Enter', activeIndex: 0, resultCount: 1 }).action,
    'choose'
  )
  assert.equal(
    getSettingsSearchKeyAction({ key: 'Escape', activeIndex: 2, resultCount: 3 }).action,
    'dismiss'
  )
})
