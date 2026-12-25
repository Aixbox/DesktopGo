export {
  createSkillStore,
  skillSteps,
  type Skill,
  type SkillDraft,
  type SkillRef,
  type SkillStore,
} from './store'
export { registerSkillCapabilities, type SkillHost } from './capabilities'
export { SkillManager } from './SkillManager'
export { skillMessages } from './messages'

export const skillCoverage = (['search', 'load', 'preview', 'save', 'edit', 'delete'] as const).map(
  action => {
    const key = `skills.${action}`
    const local = action === 'save' || action === 'edit' || action === 'delete'
    const capabilities = local ? [] : [key]
    return {
      key,
      entry: `SkillManager / ${action}`,
      capabilities,
      desktopGoCli: capabilities,
      authorization: local
        ? { risk: 'L2', handling: 'local-user-only' }
        : action === 'preview'
          ? { risk: 'L1', handling: 'preview-only' }
          : { risk: 'L0', handling: 'read' },
      priority: 'P1',
      gap: local
        ? 'Local recipe management requires a user action; no model or CLI mutation.'
        : null,
      tests: ['A10', `skills.test.js:${action}`],
    }
  }
)
