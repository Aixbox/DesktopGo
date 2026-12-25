import { compile } from '@earendil-works/pi-schema'
import { getId, type WidgetItem, type PersistedLayout } from '../../../icon-grid/model'
import { buildCanonicalPlacements } from '../../../icon-grid/domain/canonicalLayout'
import {
  checkScope,
  refuse,
  success,
  type OperationContext,
  type Result,
} from '../../contracts/index'
import { protection, publicLabel, validMeasurement } from '../../groups/baseline'
import { checkDraft, draftItems } from '../../draftLayout'
import { gridKeys } from '../../settings/catalog'
import {
  Blocked,
  coordinates,
  ensure,
  finalizeGrid,
  pageId,
  place,
  setGroup,
  sidebarPositions,
} from './grid'
import {
  widgetSchemas,
  type Destination,
  type WidgetChange,
  type WidgetCommand,
  type WidgetSnapshot,
} from './operations'

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const safeId = (id: string) => !!id && id.length <= 256 && !/[\\/\p{Cc}\p{Cf}]/u.test(id)
const providerKey = (name: string) => (/^[\w.-]{1,100}$/.test(name) ? name : null)
function positions(layout: PersistedLayout, scroll: boolean) {
  if (scroll) return sidebarPositions(layout, draftItems(layout))
  const result = new Map<string, Destination>()
  layout.slots!.forEach((id, index) => {
    if (id) result.set(id, coordinates(index, layout.columns!, layout.pageSize!))
  })
  return result
}
function container(at: Destination) {
  return at.groupId ?? pageId(at.page!)
}
function details(item: WidgetItem) {
  const { spanX, spanY, minSpanX, minSpanY, maxSpanX, maxSpanY } = item
  return {
    id: getId(item),
    provider: providerKey(item.provider),
    label: publicLabel(item.label),
    spanX,
    spanY,
    minSpanX,
    minSpanY,
    maxSpanX,
    maxSpanY,
  }
}
function baseline(state: WidgetSnapshot, context: OperationContext) {
  const { preview } = state
  const { original, draft, measurement, settings, layoutRevision, mode } = preview
  const { columns, rows } = measurement
  ensure(validMeasurement(preview), 'unavailable')
  ensure(
    context.baseline === settings.baseline &&
      (original?.revision ?? 0) === layoutRevision &&
      (settings.target.launchpadGridViewMode ?? context.layoutMode) === mode &&
      (mode === context.layoutMode ||
        settings.diffs.some(d => d.key === 'launchpadGridViewMode' && d.target === mode)) &&
      draft.columns === columns &&
      draft.pageSize === columns * rows &&
      draft.geometryKey === measurement.geometryKey,
    'conflict'
  )
  if (original)
    ensure(
      equal(
        original.dockKeys.map(id => id?.replace(/^(desktop|customapp):/, '') ?? null),
        draft.dockKeys
      ),
      'conflict'
    )
  const keys = draft.items.flatMap(i =>
    i.type === 'icon' ? [i.key] : i.type === 'folder' ? i.children : []
  )
  const items = draftItems(draft)
  const ids = items.map(getId)
  const groups = draft.scrollGroups ?? []
  const scroll = mode === 'scroll'
  ensure(scroll === !!groups.length && items.length === draft.items.length)
  const all = [
    ...keys,
    ...items.filter(i => i.kind !== 'icon').map(getId),
    ...groups.map(g => g.id),
  ]
  ensure(new Set(all).size === all.length)
  const outer = ids.filter(id => !draft.dockKeys.includes(id)).sort()
  ensure(draft.slots && equal(draft.slots.filter(Boolean).sort(), outer), 'conflict')
  if (scroll) ensure(equal(groups.flatMap(g => g.itemIds).sort(), outer), 'conflict')
  checkDraft(draft, keys)
  const canonical = buildCanonicalPlacements(draft)
  checkDraft({ ...draft, placements: canonical }, keys)
  // The canonical migrator can rescue a collision by appending the displaced item.
  // Reject such an input instead of quietly moving someone else's icon.
  const verifyAnchors = (placements: typeof canonical) => {
    for (const p of placements) {
      if (p.container === 'workspace')
        ensure(draft.slots![p.page * columns * rows + p.row * columns + p.col] === p.id, 'conflict')
    }
  }
  verifyAnchors(canonical)
  if (draft.placements) verifyAnchors(draft.placements)
  const at = positions(draft, scroll)
  const allowed = new Set(context.scope.allowedIds)
  // W03 protects widgets from generic sorting. Only this explicit capability may target one.
  const explicit = new Set([
    ...context.scope.protectedIds,
    ...state.protectedIds,
    ...draft.dockKeys,
  ])
  const { protectedIds, children } = protection(
    { ...state, currentGroupId: null, reservedGroupIds: [] },
    context
  )
  const widgets = items.filter((i): i is WidgetItem => i.kind === 'widget')
  for (const widget of widgets)
    if (!explicit.has(getId(widget)) && !explicit.has(widget.id)) protectedIds.delete(getId(widget))
  const visible = (id: string) => safeId(id) && allowed.has(id) && !protectedIds.has(id)
  const available = (provider: string) => !state.unavailableProviders?.includes(provider)
  // The shipped WidgetTile renders metadata only. Do not advertise clock/weather services.
  const templates = [
    { provider: 'placeholder', minSpanX: 1, minSpanY: 1, maxSpanX: columns, maxSpanY: rows },
    ...(state.templates ?? []),
  ]
    .filter(t => providerKey(t.provider) && available(t.provider))
    .map(({ provider, minSpanX, minSpanY, maxSpanX, maxSpanY }) => ({
      provider,
      minSpanX,
      minSpanY,
      maxSpanX,
      maxSpanY,
    }))
  ensure(new Set(templates.map(t => t.provider)).size === templates.length)
  return { at, scroll, keys, all, visible, protectedIds, children, widgets, available, templates }
}

export function queryWidgets(
  state: WidgetSnapshot,
  context: OperationContext,
  args: Extract<WidgetCommand, { id: 'widget.query' }>['args']
) {
  try {
    ensure(compile(widgetSchemas['widget.query']).check(args))
    const { at, visible, widgets, templates, available } = baseline(state, context)
    const { offset = 0, limit = 30, widgetId } = args
    const matches = widgets.filter(w => {
      const id = getId(w),
        pos = at.get(id)
      return (!widgetId || widgetId === id) && visible(id) && pos && visible(container(pos))
    })
    if (widgetId && !matches.length) return refuse('missing')
    const targetIds = new Set<string>()
    const list = matches.slice(offset, offset + limit).map(w => {
      const position = at.get(getId(w))!
      targetIds.add(getId(w))
      targetIds.add(container(position))
      return { ...details(w), position, available: available(w.provider) }
    })
    const {
      mode,
      measurement: { columns, rows },
    } = state.preview
    const scope = checkScope(context.scope, 'widget.query', [...targetIds])
    if (!scope.ok) return refuse(scope.reason)
    return success({
      targetIds: [...targetIds],
      output: {
        mode,
        columns,
        rows,
        templates,
        configurable: ['label'],
        widgets: list,
        total: matches.length,
        nextOffset: offset + limit < matches.length ? offset + limit : null,
      },
    })
  } catch (error) {
    return refuse(error instanceof Blocked ? error.reason : 'invalid')
  }
}

export function planWidgetChange(
  state: WidgetSnapshot,
  context: OperationContext,
  command: Exclude<WidgetCommand, { id: 'widget.query' }>
): Result<WidgetChange> {
  try {
    ensure(
      Object.prototype.hasOwnProperty.call(widgetSchemas, command.id) &&
        (command.id as string) !== 'widget.query' &&
        compile(widgetSchemas[command.id]).check(command.args)
    )
    ensure(context.mode !== 'suggest' && context.scope.operations.includes(command.id), 'denied')
    const {
      at,
      scroll,
      keys,
      all,
      visible,
      protectedIds,
      children,
      widgets,
      available,
      templates,
    } = baseline(state, context)
    const before = structuredClone(state.preview),
      preview = structuredClone(before)
    const change: WidgetChange = {
      before,
      preview,
      targetIds: [],
      createdIds: [],
      alternatives: [],
      diffs: [],
    }
    const {
      draft,
      measurement: { rows, columns },
      settings,
    } = preview
    const targets = new Set<string>()
    function touch(id: string) {
      ensure(!protectedIds.has(id), 'protected')
      ensure(visible(id), 'denied')
      targets.add(id)
    }
    const adding = command.id === 'widget.add'
    const id = adding
      ? state.reservedWidgetIds.find(
          key => key.startsWith('widget:') && key.length > 7 && !all.includes(key) && visible(key)
        )
      : command.args.widgetId
    ensure(id, 'denied')
    touch(id)
    const old = widgets.find(w => getId(w) === id)
    if (!adding) {
      ensure(old && at.has(id), 'missing')
      touch(container(at.get(id)!))
      ensure(available(old.provider) || command.id === 'widget.delete', 'unavailable')
    }
    const destination = 'destination' in command.args ? command.args.destination : undefined
    if (destination) {
      ensure(scroll ? !!destination.groupId : !!destination.page)
      touch(container(destination))
    }
    if ('label' in command.args) {
      const label = command.args.label
      ensure(
        label.trim() &&
          label.trim() === label &&
          publicLabel(label) === label &&
          !/[\\/]/.test(label)
      )
    }
    const item = draft.items.find(i => i.type === 'widget' && `widget:${i.id}` === id)
    if (adding) {
      const template = templates.find(t => t.provider === command.args.provider)
      ensure(template, 'unavailable')
      const { label, spanX, spanY } = command.args
      draft.items.push({ type: 'widget', id: id.slice(7), ...template, label, spanX, spanY })
      change.createdIds.push(id)
    } else {
      ensure(item?.type === 'widget', 'missing')
      if (command.id === 'widget.delete') {
        draft.items.splice(draft.items.indexOf(item), 1)
        draft.slots![draft.slots!.indexOf(id)] = null
      } else if (command.id === 'widget.configure') item.label = command.args.label
      else if (command.id === 'widget.resize') {
        item.maxSpanX ??= old!.maxSpanX
        item.maxSpanY ??= old!.maxSpanY
        item.spanX = command.args.spanX
        item.spanY = command.args.spanY
      }
    }
    if (scroll && (destination || command.id === 'widget.delete')) setGroup(draft, id, destination)
    const items = draftItems(draft)
    const widget = items.find(i => getId(i) === id)
    change.targetIds = [...targets]
    if (widget && command.id !== 'widget.configure') {
      ensure(widget.kind === 'widget')
      ensure(
        widget.spanX >= widget.minSpanX &&
          widget.spanX <= widget.maxSpanX &&
          widget.spanY >= widget.minSpanY &&
          widget.spanY <= widget.maxSpanY
      )
      ensure(widget.spanX <= columns && widget.spanY <= rows, 'unavailable')
      place(change, items, widget, destination, visible)
      if (change.blocked) {
        const scope = checkScope(context.scope, command.id, change.targetIds)
        if (!scope.ok) return refuse(scope.reason)
        return success({ ...change, preview: structuredClone(before), createdIds: [] })
      }
    }
    finalizeGrid(draft, items)
    checkDraft(draft, keys)
    const next = positions(draft, scroll)
    for (const [key, pos] of at) {
      if (key === id || equal(pos, next.get(key))) continue
      ensure(next.has(key), 'conflict')
      ensure(!widgets.some(other => getId(other) === key), 'protected')
      touch(key)
      touch(container(pos))
      touch(container(next.get(key)!))
      children.get(key)?.forEach(touch)
    }
    change.targetIds = [...targets]
    const scope = checkScope(context.scope, command.id, change.targetIds)
    if (!scope.ok) return refuse(scope.reason)
    function summary(layout: PersistedLayout, locations: Map<string, Destination>) {
      const value = layout.items.find(i => i.type === 'widget' && `widget:${i.id}` === id)
      return JSON.stringify({
        widget:
          value?.type === 'widget'
            ? {
                id,
                label: publicLabel(value.label),
                provider: providerKey(value.provider),
                spanX: value.spanX,
                spanY: value.spanY,
              }
            : null,
        positions: change.targetIds
          .filter(key => locations.has(key))
          .map(key => ({ id: key, ...locations.get(key) })),
      })
    }
    const previous = summary(before.draft, at),
      after = summary(draft, next)
    if (previous === after) return success({ ...change, preview: structuredClone(before) })
    change.diffs.push({
      kind: 'action',
      id: `${command.id}:${before.planId}:${before.revision}`,
      capabilityId: command.id,
      capabilityVersion: 1,
      targetIds: change.targetIds,
      before: previous,
      after,
      dependsOn: settings.diffs.filter(d => gridKeys.some(k => k === d.key)).map(d => d.id),
      risk: 'L2',
      preview: 'live',
      recovery: 'undo',
    })
    return success(change)
  } catch (error) {
    return refuse(error instanceof Blocked ? error.reason : 'invalid')
  }
}
