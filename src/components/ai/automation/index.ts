export { AutomationHost, AutomationManager } from './Automation'
export { automationMessages } from './messages'
export const automationCoverage = [
  'group',
  'suggest',
  'remind',
  'sort',
  'model',
  'web',
  'authorize',
  'dry-run',
  'pause',
  'resume',
  'revoke',
  'cancel',
  'history',
  'undo',
  'clear',
].map(action => ({
  requirement: 'AUTO-01',
  action,
  ui: 'AutomationManager',
  ai: null,
  cli: null,
  priority: 'P2',
  authorization: 'local-owner',
  gap: 'Local automation only. Neither models nor CLI may issue or expand grants.',
  test: 'automation.test.js',
}))
