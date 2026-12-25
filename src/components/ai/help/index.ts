import { diagnoseHelp, type DiagnosisRequest } from './diagnosis'
import { searchBundledHelp } from './knowledge'

export { HelpCard } from './HelpCard'
export { helpMessages } from './messages'
export { bundledVersion, searchBundledHelp, searchLocalHelp } from './knowledge'
export type { HelpQuery, HelpCitation, LocalDocument, HelpGrant } from './knowledge'
export type { DiagnosisRequest, HelpTopic } from './diagnosis'

// Register only these one-argument functions. Optional local grants, probes,
// and navigation callbacks are host capabilities, not tool parameters.
export function diagnoseDesktopGo(request: DiagnosisRequest) {
  return diagnoseHelp(request)
}
const readOnly = {
  version: 1,
  risk: 'L0',
  readOnly: true,
  preview: false,
  undo: false,
  network: false,
  permission: 'task-scoped-read',
  acceptance: 'HELP-01',
  external: 'DesktopGo CLI',
} as const
export const helpCapabilities = [
  {
    ...readOnly,
    id: 'help.search',
    object: 'bundled-document',
    aliases: ['帮助', '发布说明', 'user guide', 'release notes'],
    dependencies: ['bundled-help'],
    unavailable: 'version_unavailable',
    parameters: {
      query: '1..160',
      language: ['zh', 'en'],
      version: 'optional exact version',
      source: ['guide', 'release', 'all'],
      page: '0..999',
    },
    run: searchBundledHelp,
  },
  {
    ...readOnly,
    id: 'help.diagnose',
    object: 'runtime-snapshot',
    aliases: ['伴随搜索', '快捷键', '搜索服务', 'companion search', 'shortcut', 'Everything'],
    dependencies: ['desktop-runtime'],
    unavailable: 'unknown',
    parameters: {
      topic: ['companion', 'launchpadShortcut', 'searchShortcut', 'service'],
      language: ['zh', 'en'],
    },
    run: diagnoseDesktopGo,
  },
] as const
