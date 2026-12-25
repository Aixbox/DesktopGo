import type { PiRun } from '../piAgent'
import { createPiHost } from '../runtime/catalog'
import { snapshotIds } from '../runtime/privacy'
import { readPreferencePolicy, protectScope } from '../preferences/index'
import { scopeAuthority } from './approval'
import { layoutIndex } from './impacts'
import { pinnedIds } from './inventory'
import { callerId } from './scope'
import type { OperationContext } from '../contracts'
import { ensure } from '../plans/journal'

// Explicit editing of an existing legacy card is the sole compatibility route.
// W01 compares the *complete* current snapshot to this set before exposing it.
export async function legacyEdit(input: PiRun, live: () => boolean) {
  ensure(input.requireGroups && input.draft && input.sessionId, 'denied')
  const { layout, version } = input.draft,
    scope = layout.scrollGroups ? 'scroll' : 'paged'
  const ids = snapshotIds({ icons: [], scope, layout, version, dock: layout.dockKeys })
  const policy = await readPreferencePolicy(),
    index = layoutIndex(layout)
  const context: OperationContext = {
    source: 'chat',
    callerId,
    taskId: input.requestId,
    sessionId: input.sessionId,
    mode: 'collaborate',
    layoutMode: scope,
    containerId: null,
    selectedIds: [],
    locked: true,
    baseline: version,
    authorizationVersion: policy.revision,
    scope: protectScope(
      policy,
      {
        allowedIds: ids,
        protectedIds: pinnedIds(layout),
        operations: [
          'icons_list',
          'search_icons',
          'get_layout',
          'get_current_draft',
          'validate_layout',
          'organize_icons',
          'arrange_layout',
          'place_items',
          'compact_layout',
          'rename_folder',
        ],
      },
      ids.map(id => ({
        id,
        topics: [...(index.get(id.replace(/^(desktop|customapp):/, '')) ?? [])],
      }))
    ),
  }
  ensure(!context.scope.protectedIds.length && live(), 'protected')
  const host = createPiHost(
    scopeAuthority(() => (live() ? context : undefined), Date.now() + 600000)
  )
  return host.bind(context, { budget: live })
}
