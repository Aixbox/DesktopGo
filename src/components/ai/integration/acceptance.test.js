import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { build } from 'vite'
import { actions } from './ledger.js'

// Load real TSX-dependent modules without a webview, persistent store or network.
const [bundle] = await build({
  logLevel: 'error',
  build: {
    write: false,
    lib: { entry: 'src/components/ai/integration/acceptance.js', formats: ['es'] },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
const m = await import(
  'data:text/javascript;base64,' +
    Buffer.from(bundle.output.find(x => x.isEntry).code).toString('base64')
)
const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const words = s => s.split(' ')
const strings = s => [...s.matchAll(/'([\w.-]+)'/g)].map(x => x[1])
const protocol = source('cli/protocol.ts')
const fields = strings(protocol.match(/const keys = \[([^\]]+)\]/)[1])
const settings = [
  ...source('../../lib/settingsStore.ts')
    .match(/type SettingValueMap = \{([^}]+)\}/)[1]
    .matchAll(/^\s+(\w+):/gm),
].map(x => x[1])
const ui = m.SETTINGS_SEARCH_CATALOG.flatMap(section => section.settings.map(x => x.id))
const handlers = [
  ...new Set(
    ['Assistant', 'Cards'].flatMap(file =>
      [...source(`conversation/${file}.tsx`).matchAll(/\bc\.(\w+)/g)].map(x => x[1])
    )
  ),
].filter(id => !words('get safely subscribe error').includes(id))
const schemaIds = [
  ...Object.keys(m.groupSchemas),
  ...Object.keys(m.widgetSchemas),
  ...m.entryKinds.map(k => 'entry.' + k),
  ...m.libraryActions,
  ...Object.values(m.searchCapabilities).map(c => c.id),
]
const exact = (observed, expected) =>
  assert.deepEqual([...new Set(observed)].sort(), [...new Set(expected)].sort())
// Search aliases are navigation targets, not additional actions. Each points to
// an inventoried action. Do not derive this mapping from the coverage exports.
const targets = {
  'reopen-onboarding': 'onboardingPending',
  'theme-mode': 'themeMode',
  'icon-size': 'iconSize',
  'icon-corner-radius': 'iconCornerRadius',
  'icon-opacity': 'iconOpacity',
  'window-mode': 'windowMode',
  'title-lines': 'titleLineCount',
  'dock-enabled': 'dockEnabled',
  'drawer-mode': 'drawerModeEnabled',
  'window-persistent': 'windowPersistent',
  'desktop-tile': 'desktopTileEnabled',
  'move-dropped-files': 'moveDroppedFiles',
  'hide-on-icon-drag-out': 'hideOnIconDragOut',
  'import-folder': 'importedFilesDirectory',
  'launch-on-startup': 'launchOnStartup',
  'file-dialog-search': 'fileDialogSearchEnabled',
  'launchpad-shortcut': 'launchpadShortcut',
  'search-shortcut': 'searchShortcut',
  'launchpad-open-focus': 'launchpadOpenFocusTarget',
  'accent-color': 'themeAccentColor',
  'selected-foreground-tone': 'selectedForegroundTone',
  'folder-material': 'folderMaterial',
  'custom-background': 'launchpadBackgroundImage',
  'background-overlay': 'launchpadBackgroundOverlay',
  'background-blur': 'launchpadBackgroundBlur',
  'label-tone': 'launchpadLabelTone',
  'auto-extract-accent': 'autoExtractThemeColor',
  'hidden-icons': 'showHiddenIconsEntry',
  'delete-source-files': 'deleteIconSourceFile',
  'delete-new-file-source': 'deleteNewFileSource',
  'new-file-save-path': 'createFileTargetDir',
  'ai-usage': 'usage.filter',
  'ai-web': 'web.configure',
  'ai-model': 'product.switchModel',
  'ai-category-knowledge': 'remember',
  'saved-layouts': 'library.list',
  'layout-history': 'library.preview',
  'backup-create': 'backup.create',
  'backup-restore': 'backup.restore',
  'app-update': 'product.checkUpdate',
  'app-information': 'product.version',
}
const searchFields = words(
  'live-search auto-select-first open-on-enter open-on-double-click debounce default-filter default-sort max-results remember-filter match-path match-case regex whole-word'
)
const resolve = id => targets[id] ?? (searchFields.includes(id) ? 'search.save' : id)
const productIds = m.productCoverage.map(row => {
  if (row.requirement === 'MEM-01') return 'preferences.' + row.action
  if (row.requirement === 'AUTO-01')
    return ['undo', 'revoke', 'cancel'].includes(row.action) ? row.action + '-rule' : row.action
  const id = row.id ?? row.key
  return (
    {
      'assistant.review.automation': 'authorize',
      'assistant.review.models': 'product.models',
      'assistant.review.visual': 'visual.local',
      'assistant.review.backup': 'backup.status',
    }[id] ?? id
  )
})
const expected = new Set([
  ...settings,
  ...ui.map(resolve),
  ...handlers,
  ...schemaIds,
  ...productIds,
  ...m.previewCoverage.map(x => (x.key === 'entry.icon' ? 'menu.icon' : x.key)),
  ...m.reads.filter(x => !x.startsWith('settings.')),
  ...m.drafts.filter(x => !x.startsWith('settings.')),
])
test('CAP-04: six real settings controls have navigation but no assistant write route', () => {
  const gaps = actions.filter(row => row.ai === '待支持')
  exact(
    gaps.map(row => row.id),
    words(
      'appearance-presets shortcut-ranking best-match-folders registered-apps catalog-file-types auto-start-runtime'
    )
  )
  for (const row of gaps) {
    const component = row.entry.split(' / ').at(-1)
    const folder = row.id === 'appearance-presets' ? 'settings' : 'search'
    assert.ok(ui.includes(row.id))
    assert.ok(source(`../${folder}/${component}.tsx`).includes(`settingId="${row.id}"`))
    assert.equal(row.cli, '无')
  }
})
function audit(rows, ids = expected) {
  const map = new Map(rows.map(row => [row.id, row]))
  assert.equal(map.size, rows.length, 'duplicate action')
  for (const id of ids) assert.ok(map.has(id), `missing action ${id}`)
  for (const row of rows) {
    for (const key of ['entry', 'risk', 'priority', 'ai', 'cli', 'test'])
      assert.ok(row[key]?.trim(), `${row.id} missing ${key}`)
    if (row.ai !== '确认应用' || row.cli === '无')
      assert.ok(row.reason?.trim(), `${row.id} missing reason`)
  }
}
test('P0-14: setting map, UI navigation, conversation controls, registries and schemas have reviewed actions', () => {
  audit(actions)
  exact(settings, m.catalogKeys)
  assert.equal(settings.length, 38)
  console.log(
    'independent actions',
    expected.size,
    'additional manual inventory',
    actions.filter(a => !expected.has(a.id)).map(a => a.id)
  )
  exact(
    m.preferenceKeys,
    words(
      'matchCase matchPath regex matchWholeWord sortBy maxResultsPerPage defaultFilter rememberLastFilter autoSelectFirst openOnDoubleClick openOnEnter liveOnType debounceMs'
    )
  )
  for (const p of ['P0', 'P1', 'P2']) {
    const rows = actions.filter(r => r.priority === p),
      open = rows.filter(r => r.ai !== '本人')
    console.log(
      p,
      'registered',
      rows.length,
      'implemented',
      open.filter(r => ['读取', '预览', '确认应用'].includes(r.ai)).length,
      'eligible',
      open.length
    )
  }
})
for (const [kind, id] of [
  ['UI', 'new-ui-action'],
  ['schema', 'group.new'],
])
  test(`CAP-04 rejects an unregistered ${kind}`, () =>
    assert.throws(() => audit(actions, [...expected, id]), /missing action/))
for (const key of ['reason', 'test'])
  test(`CAP-04 rejects absent ${key}`, () =>
    assert.throws(
      () => audit(actions.map((r, i) => (i ? r : { ...r, [key]: ' ' }))),
      new RegExp('missing ' + key)
    ))

test('EXT-01: external projection matches the real CLI routes, not module suggestions', () => {
  exact(fields, words('iconSize titleLineCount themeMode'))
  exact(m.reads, [
    ...actions.filter(r => r.cli === '读取').map(r => r.id),
    'settings.query',
    'settings.validate',
  ])
  exact(m.drafts, [
    ...actions.filter(r => r.cli === '预览并申请' && !settings.includes(r.id)).map(r => r.id),
    'settings.plan',
  ])
  exact(
    actions.filter(r => r.cli !== '无' && settings.includes(r.id)).map(r => r.id),
    fields
  )
  exact(
    strings(protocol.match(/const controls = \[([^\]]+)\]/)[1]),
    words('submit undo result cancel')
  )
})

test('P0-13: distinguish full, compact and actually granted legacy operations', () => {
  const names = opts => m.createPiTools(opts).tools.map(t => t.name)
  const allowed = strings(source('conversation/legacy.ts').match(/operations: \[([^\]]+)\]/)[1])
  const compact = words(
    'icons_list search_icons organize_icons get_user_preferences arrange_layout place_items compact_layout get_layout move_to_dock move_to_page move_folder merge_folders rename_folder'
  )
  exact(names({ pageLimit: 4 }), compact)
  exact(names({}), [
    ...compact,
    ...words(
      'get_current_draft create_folder update_group resize_folder dissolve_folder move_icons validate_layout add_website_icon'
    ),
  ])
  exact(
    allowed,
    words(
      'icons_list search_icons get_layout get_current_draft validate_layout organize_icons arrange_layout place_items compact_layout rename_folder'
    )
  )
})

test('assistant name, menu instructions and accessibility labels resolve in both languages', () => {
  for (const [zh, en] of [
    ['AI 助手', 'AI Assistant'],
    ['打开 AI 助手', 'Open AI Assistant'],
    ['AI 助手示例', 'AI Assistant example'],
    ['AI 助手已打开，点击切换到对话', 'AI Assistant is open. Click to switch to chat.'],
  ]) {
    assert.equal(m.translate(zh, {}, 'zh'), zh)
    assert.equal(m.translate(zh, {}, 'en'), en)
  }
  for (const file of ['../onboarding/guideSteps.ts', '../settings/AiSettingsPanel.tsx']) {
    const zh = source(file).match(/'([^'\n]+「AI 助手」[^'\n]*)'/)[1]
    assert.match(m.translate(zh, {}, 'en'), /AI Assistant/)
  }
})
