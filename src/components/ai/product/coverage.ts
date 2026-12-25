// W11: metadata only. These exports confer no permissions. Keep the original
// per-module coverage and localization records (some modules use bilingual maps).
import { searchCoverage, searchMessages } from './search/index'
import { modelUpdateCoverage, modelUpdateMessages } from './modelUpdate/index'
import { backupFlowMessages } from './backup/messages'
import { helpMessages } from '../help/messages'
import { scenarioCoverage, scenarioMessages } from '../scenarios/index'
import { skillCoverage, skillMessages } from '../skills/index'
import { preferenceCoverage, preferenceMessages } from '../preferences/index'
import { automationCoverage, automationMessages } from '../automation/index'
import { visualMessages } from '../visual/messages'

const actions = [
  ['help.search', 'HELP-01', 'HelpCard', 'L0', 'read'],
  ['help.diagnose', 'HELP-01', 'HelpCard', 'L0', 'read'],
  ['backup.status', 'OPS-01', 'BackupGuide', 'L0', 'read'],
  ['assistant.review.backup', 'OPS-01', 'BackupGuide', 'L1', 'review'],
  ['backup.create', 'OPS-01', 'BackupPanel', 'L3', 'personal'],
  ['backup.verify', 'OPS-01', 'BackupPanel', 'L3', 'personal'],
  ['backup.restore', 'OPS-01', 'BackupPanel', 'L4', 'personal'],
  ['assistant.review.models', 'OPS-02', 'ModelUpdateCard', 'L1', 'review'],
  ['assistant.review.visual', 'VIS-01', 'WallpaperThemeCard', 'L1', 'review'],
  ['visual.local', 'VIS-01', 'WallpaperThemeCard', 'L0', 'personal'],
  ['visual.send', 'VIS-01', 'WallpaperThemeCard', 'L3', 'personal'],
  ['visual.theme', 'VIS-01', 'WallpaperThemeCard → settings.plan', 'L1', 'personal'],
  ['assistant.review.automation', 'AUTO-01', 'AutomationManager', 'L1', 'review'],
] as const
export const productCoverage = [
  ...searchCoverage,
  ...modelUpdateCoverage,
  ...scenarioCoverage,
  ...skillCoverage,
  ...preferenceCoverage,
  ...automationCoverage,
  ...actions.map(([key, requirement, entry, risk, handling]) => ({
    key,
    entry,
    capabilities: handling === 'personal' ? [] : [key],
    desktopGoCli: handling === 'read' ? [key] : [],
    authorization: { risk, handling },
    priority: requirement === 'VIS-01' || requirement === 'AUTO-01' ? 'P2' : 'P1',
    gap:
      handling === 'read'
        ? null
        : 'Requires the trusted DesktopGo window and a separate local gesture; no CLI effect.',
    tests: [
      requirement,
      requirement === 'VIS-01'
        ? 'visual.test.js'
        : requirement === 'AUTO-01'
          ? 'automation.test.js'
          : 'integration.test.js',
    ],
  })),
] as const
export const productMessages = {
  searchMessages,
  helpMessages,
  backupFlowMessages,
  modelUpdateMessages,
  skillMessages,
  scenarioMessages,
  preferenceMessages,
  visualMessages,
  automationMessages,
}
