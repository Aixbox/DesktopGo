import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import { assistantConsumers } from './consumers'
import {
  projectedInventory,
  projectionRequest,
  requestInventory,
  type ProjectionRequest,
} from './inventory'
import { listLayoutVersions } from '../../layout-library/layoutLibrary'
import { checkScope, type OperationContext } from '../contracts/index'
import { ensure } from '../plans/journal'
import { equal } from '../plans/layout'
import { protectScope, type PreferencePolicy } from '../preferences/index'
import { entryInfo, entryKinds, libraryTarget } from '../resources/entries/catalog'
import { desktopEntries } from '../resources/entries/service'
import { versionOf } from '../resources/entries/prepare'
import {
  actions,
  buildLibraryPipeline,
  layoutTargets,
  loadLibrarySnapshot,
  snapshot,
  type SnapshotReader,
} from '../resources/library/model'
import { publicValue } from '../runtime/privacy'
import { changedLayoutImpacts } from '../preferences/layoutImpacts'
import { protectedTopic } from './impacts'
import { isLayout, type Choice, type Selection, type Inventory } from './scope'

export function versionPipeline(
  read: SnapshotReader,
  measure: Parameters<typeof buildLibraryPipeline>[1],
  allowDock: boolean,
  policy: PreferencePolicy
) {
  const pipeline = buildLibraryPipeline(read, measure)
  return {
    ...pipeline,
    async build(input: Parameters<typeof pipeline.build>[0]) {
      const result = await pipeline.build(input)
      for (const { topics } of changedLayoutImpacts(result))
        for (const topic of topics)
          ensure((topic !== 'dock' || allowDock) && !protectedTopic(policy, topic), 'protected')
      return result
    },
  }
}
export async function visibleVersion() {
  const version = versionOf(await desktopEntries.read(libraryTarget), libraryTarget)
  ensure(version, 'conflict')
  return version
}
export async function selectedInventory(
  choice: Extract<Selection['choice'], { kind: 'resources' }>,
  live: () => boolean
): Promise<Inventory> {
  const icons: Inventory['icons'] = []
  if (choice.source === 'library')
    ensure(choice.libraryVersion === (await visibleVersion()), 'conflict')
  for (const id of choice.selectedIds) {
    ensure(live() && /^[a-zA-Z0-9_-]{1,128}$/.test(id), 'denied')
    const lib = await desktopEntries.read(id, 'remove')
    const icon = lib.changed[0]
    ensure(
      live() && versionOf(lib, id) && icon && icon.item_type !== 'special' && !icon.hiddenEntry,
      'protected'
    )
    icons.push({
      id,
      name: publicValue(icon.name, []) ? icon.name : '',
      item_type: icon.item_type,
      origin: icon.origin,
      path: '',
      target_path: '',
      icon_base64: '',
    })
  }
  return { icons, layout: null, mode: choice.layoutMode }
}
export async function taskInventory(choice: Choice, mode: Inventory['mode'], live: () => boolean) {
  let inventory: Inventory = { mode, layout: null, icons: [] }
  let projection: ProjectionRequest | undefined
  if (choice.kind === 'resources') inventory = await selectedInventory(choice, live)
  if (isLayout(choice) || choice.kind === 'versions') {
    if (choice.kind === 'selection' && choice.source === 'library' && 'libraryVersion' in choice)
      ensure((await visibleVersion()) === choice.libraryVersion, 'conflict')
    const layout = await readLayoutStrict(choice.layoutMode)
    const hidden = await assistantConsumers.effective('showHiddenIconsEntry')
    ensure(typeof hidden === 'boolean', 'missing')
    projection =
      choice.kind === 'versions'
        ? { ids: [], hidden, excluded: [] }
        : projectionRequest(choice, layout, hidden)
    inventory = projectedInventory(await requestInventory(projection), layout, choice.layoutMode)
  }
  return { inventory, projection }
}
export async function prepareResources(
  selection: Selection,
  ctx: OperationContext,
  inventory: Inventory,
  policy: PreferencePolicy,
  current: () => boolean
) {
  const { choice } = selection
  if (choice.kind !== 'resources' && choice.kind !== 'versions') return
  const grant = (ids: string[], ops: readonly string[]) => {
    const scope = ctx.scope
    ctx.scope = protectScope(
      policy,
      {
        ...scope,
        allowedIds: [...new Set([...scope.allowedIds, ...ids])].filter(
          id => !scope.protectedIds.includes(id)
        ),
        operations: [...new Set([...scope.operations, ...ops])],
      },
      [...scope.allowedIds, ...ids].map(id => ({
        id,
        topics: [
          choice.kind === 'versions'
            ? 'layout'
            : id === 'resources.categories' && !choice.selectedIds.includes(id)
              ? 'categories'
              : 'icons',
        ],
      }))
    )
  }
  if (choice.kind === 'resources') {
    const version = await visibleVersion()
    if (choice.source === 'library') ensure(choice.libraryVersion === version, 'conflict')
    const categories = selection.categories && !protectedTopic(policy, 'categories')
    const entries = entryKinds.filter(k =>
      choice.source === 'library'
        ? !['websiteAdd', 'import'].includes(k)
        : ['websiteAdd', 'import'].includes(k)
    )
    grant(
      [
        ...(choice.source === 'chat' ? [libraryTarget] : []),
        'resources.visibility.picker',
        ...(categories ? ['resources.categories'] : []),
      ],
      [
        'resources.icons.audit',
        'resources.visibility.request',
        'layout.crossMode',
        ...entries.flatMap(k => [entryInfo(k).id, entryInfo(k, true).id]),
        ...(categories
          ? ['resources.categories.query', 'resources.categories.plan', 'resources.categories.edit']
          : []),
      ]
    )
    return { version }
  }
  const versions =
    choice.source === 'library'
      ? [...choice.selectedIds]
      : (await listLayoutVersions(choice.layoutMode)).map(v => v.id)
  grant([`library:${choice.layoutMode}`, ...versions], actions)
  const state = await loadLibrarySnapshot(ctx, inventory.icons, choice.versionRevision)
  ensure(equal(state.current, inventory.layout), 'conflict')
  grant(
    [
      ...layoutTargets(state.current),
      ...inventory.icons.map(i => i.id),
      ...[...state.layouts.values()].flatMap(layoutTargets),
    ],
    []
  )
  const authorized = structuredClone(ctx)
  const read: SnapshotReader = c => (current() && equal(c, authorized) ? state : null)
  snapshot(read, ctx)
  return { read }
}
export type ResourceSetup = NonNullable<Awaited<ReturnType<typeof prepareResources>>>
export function visibleIds(ctx: OperationContext) {
  return ctx.selectedIds.filter(id => checkScope(ctx.scope, 'resources.icons.audit', [id]).ok)
}
