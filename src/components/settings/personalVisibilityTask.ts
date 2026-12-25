import { hiddenIcons } from '../../lib/hiddenIcons'
import { peekSetting } from '../../lib/settingsStore'
import { createCategoryService } from '../ai/resources/categories/service'
import { checkPreferenceWrite } from '../ai/preferences/index'
import { entryImpacts } from '../ai/conversation/impacts'
import { createPlanCoordinator } from '../ai/plans/index'
import { ensure, unwrap } from '../ai/plans/journal'
import { approve, scopeAuthority } from '../ai/conversation/approval'
import { callerId } from '../ai/conversation/scope'
import { visibleVersion } from '../ai/conversation/resourceScope'
import type { Picker } from '../ai/conversation/visibilityEntry'
import type { ChangePlan, OperationContext } from '../ai/contracts'

// Use a separate local task and journal namespace. No chat history, model or
// cross-window result ever receives the verified ID, display name or PIN.
export function createPrivateTask(picker: Picker) {
  const abort = new AbortController()
  let context: OperationContext | undefined, identity: string | undefined
  async function identify(id: string, hidden: boolean) {
    const access = hiddenIcons.snapshot().access
    ensure(access, 'denied')
    const rows = await hiddenIcons.list(hidden ? access : undefined)
    const matches = rows.filter(row => row.id === id && row.hidden === hidden)
    ensure(matches.length === 1 && hiddenIcons.snapshot().access === access, 'conflict')
    const { name, path, target_path, item_type, origin, launch_arguments, working_directory } =
      matches[0]
    return JSON.stringify([
      name,
      path,
      target_path,
      item_type,
      origin,
      launch_arguments,
      working_directory,
    ])
  }
  const current = () =>
    !abort.signal.aborted && !picker.signal.aborted && hiddenIcons.snapshot().access
      ? context
      : undefined
  const authority = scopeAuthority(current, Date.now() + 600000)
  const service = createCategoryService(authority)
  const plans = createPlanCoordinator({ authority, ...service })
  async function draft(id: string, hide: boolean, name: string) {
    ensure(hide ? picker.ids.includes(id) : !picker.ids.length, 'denied')
    ensure((await visibleVersion()) === picker.version, 'conflict')
    unwrap(await checkPreferenceWrite(picker.revision, await entryImpacts(id)))
    identity = await identify(id, !hide)
    ensure(JSON.parse(identity)[0] === name, 'conflict')
    const layoutMode = await peekSetting('launchpadGridViewMode')
    ensure(layoutMode, 'missing')
    context = {
      taskId: picker.id,
      callerId,
      sessionId: `private:${picker.id}`,
      source: 'settings',
      mode: 'collaborate',
      layoutMode,
      locked: true,
      containerId: null,
      baseline: `${picker.revision}:${picker.version}`,
      authorizationVersion: 1,
      selectedIds: [],
      scope: { operations: ['resources.visibility.edit'], allowedIds: [id], protectedIds: [] },
    }
    ensure(current(), 'denied')
    const diff = unwrap(await service.visibility(id, hide, context))
    ensure(current(), 'denied')
    const plan = unwrap(await plans.create(context, { changes: [diff] }))
    ensure(plan, 'conflict')
    return plan
  }
  async function confirm(plan: ChangePlan) {
    const direction = plan.state === 'applied' ? 'undo' : 'submit'
    const access = hiddenIcons.snapshot().access
    const diff = plan.diffs[0]
    ensure(access && diff.kind === 'action', 'denied')
    const result = await approve({
      plan,
      direction,
      separate: plan.confirmations,
      current: () => (hiddenIcons.snapshot().access === access ? current() : undefined),
      resources: service,
      signal: abort.signal,
      verify: async () =>
        !!current() &&
        (direction === 'undo' || (await visibleVersion()) === picker.version) &&
        (await peekSetting('launchpadGridViewMode')) === plan.context.layoutMode &&
        (await identify(
          diff.targetIds[0],
          (direction === 'undo' ? diff.after : diff.before) === 'hidden'
        )) === identity,
      port: {
        async read() {
          throw Error('denied')
        },
        async write() {
          throw Error('denied')
        },
      },
    })
    const latest = unwrap(await plans.get(plan))
    if (!result.ok && (latest.state === 'preview' || latest.state === 'applied'))
      throw Error(result.reason)
    return latest
  }
  return { draft, confirm, dispose: () => abort.abort() }
}
