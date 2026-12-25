import { normalizeWebsiteUrl } from '../../../../lib/websiteIcon'
import { refuse, success, type OperationContext, type Result } from '../../contracts/index'
import type { ActionDiff } from '../../plans'
import { entryInfo, libraryTarget, type EntryArgs, type EntryKind } from './catalog'
import type { Draft, EntryServices, Library, Receipt } from './service'

export interface ImportBatch {
  version: string
  baseline: string
  advance: boolean
}
export interface LocalInput {
  batch?: ImportBatch
  kind: 'import' | 'directory' | 'arguments' | 'artwork'
  targetId: string
  raw: string
  owner: string
  until: number
}
export interface Pending {
  batch?: ImportBatch
  diff: ActionDiff
  version: string
  owner: string
  expires: number
  kind: EntryKind
  draft: Draft
  restore: Receipt['restore']
  before: string
  after: string
}
export const owner = (c: OperationContext, selection = false) =>
  JSON.stringify([
    c.taskId,
    c.sessionId,
    c.source,
    c.callerId,
    c.authorizationVersion,
    c.mode,
    c.locked,
    c.layoutMode,
    c.containerId,
    selection ? null : c.baseline,
  ])
export const validVersion = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
export const clean = (s: string) => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s)
export const localPath = (s: string) =>
  clean(s) && /^[a-z]:\\[^:<>"|?*]*$/i.test(s) && !s.split('\\').some(p => p === '.' || p === '..')
export function versionOf(lib: Library, id: string) {
  const v = lib.managed_versions?.[id === libraryTarget ? '' : id]
  if (!validVersion(v)) return
  if (lib.changed.length > 1 || lib.changed.some(icon => icon.id !== id || icon.hiddenEntry)) return
  return v
}
export function targets(kind: EntryKind, args: EntryArgs) {
  return kind === 'import' ? [libraryTarget, args.handle!] : [args.targetId]
}
function address(raw: string) {
  if (!clean(raw) || !/^https?:\/\//i.test(raw) || raw.includes('\\')) return ''
  const normalized = normalizeWebsiteUrl(raw)
  if (!normalized) return ''
  const url = new URL(normalized)
  return url.username || url.password ? '' : normalized
}
export async function prepare(
  service: EntryServices,
  kind: EntryKind,
  args: EntryArgs,
  context: OperationContext,
  input: LocalInput | undefined,
  now: number
): Promise<Result<Pending>> {
  const creating = kind === 'import' || kind === 'websiteAdd'
  if (creating !== (args.targetId === libraryTarget)) return refuse('invalid')
  if (['import', 'directory', 'arguments', 'artwork'].includes(kind)) {
    if (
      !input ||
      input.kind !== kind ||
      input.owner !== owner(context, kind === 'import') ||
      input.targetId !== args.targetId
    )
      return refuse('denied')
    if (input.until <= now) return refuse('expired')
  }
  const value = args.value?.trim() ?? ''
  if (args.value !== undefined && (!value || !clean(value) || /[\\/:*?"<>|]/.test(value)))
    return refuse('invalid')
  const url = address(args.url ?? '')
  if (args.url !== undefined && !url) return refuse('invalid')
  const batch = input?.batch
  if (
    kind === 'import' &&
    (!batch || !context.baseline || (!batch.advance && batch.baseline !== context.baseline))
  )
    return refuse('conflict')
  const lib = await service.read(
    args.targetId,
    creating ? 'version' : kind === 'remove' ? 'remove' : 'edit'
  )
  const version = versionOf(lib, args.targetId)
  if (!version || (batch && batch.version !== version)) return refuse('conflict')
  const icon = lib.changed.find(i => i.id === args.targetId)
  if (!creating && (!icon || icon.hiddenEntry)) return refuse('protected')
  if (kind === 'websiteEdit' && icon?.item_type !== 'website') return refuse('invalid')
  if (
    (kind === 'arguments' || kind === 'directory') &&
    (!icon || !['shortcut', 'executable'].includes(icon.item_type))
  )
    return refuse('invalid')
  const raw = input?.raw ?? ''
  const draft: Draft = icon
    ? await service.draft(icon)
    : {
        displayName: kind === 'import' ? raw.split('\\').pop()! : value,
        targetPath: url || raw,
        workingDirectory: '',
        customIconPath: '',
        launchArguments: '',
      }
  if (!draft.displayName || !draft.targetPath) return refuse('invalid')
  const beforeName = draft.displayName
  let before = icon ? `${beforeName} · ${draft.targetPath}` : ''
  let after = creating ? `${draft.displayName} · ${draft.targetPath}` : ''
  let restore: Receipt['restore'] = null
  switch (kind) {
    case 'websiteEdit':
      draft.targetPath = url
      after = url
      break
    case 'rename':
      restore = { displayName: beforeName }
      draft.displayName = value
      after = value
      break
    case 'artwork':
    case 'icon': {
      const {
        iconSource,
        iconText,
        iconColor,
        iconTextColor,
        generatedIconBase64,
        websiteIconBase64,
        customIconPath,
      } = draft
      if (iconSource === 'text' && !generatedIconBase64) return refuse('unavailable')
      restore = {
        iconSource,
        iconText,
        iconColor,
        iconTextColor,
        generatedIconBase64,
        websiteIconBase64,
        customIconPath,
      }
      if (kind === 'artwork') {
        Object.assign(draft, {
          iconSource: 'custom',
          iconColor: 'none',
          iconText: '',
          iconTextColor: '',
          generatedIconBase64: '',
          websiteIconBase64: '',
          customIconPath: raw,
        })
        after = raw
        break
      }
      Object.assign(draft, {
        iconSource: 'text',
        iconColor: 'ocean',
        iconText: value,
        iconTextColor: '',
        generatedIconBase64: service.render(value),
        websiteIconBase64: '',
        customIconPath: '',
      })
      if (!draft.generatedIconBase64) return refuse('invalid')
      after = value
      break
    }
    case 'directory':
      before += ` · ${draft.workingDirectory}`
      draft.workingDirectory = raw
      after = raw
      break
    case 'arguments':
      before += ` · ${draft.launchArguments}`
      draft.launchArguments = raw
      after = raw
      break
  }
  if (
    (kind === 'rename' && beforeName === after) ||
    (kind === 'websiteEdit' && icon?.target_path === after) ||
    (kind === 'arguments' && (icon?.launch_arguments ?? '') === after) ||
    (kind === 'directory' && (icon?.working_directory ?? '') === after)
  )
    return refuse('invalid')
  const meta = entryInfo(kind)
  const diff: ActionDiff = {
    kind: 'action',
    id: `entry-${crypto.randomUUID()}`,
    capabilityId: meta.id,
    capabilityVersion: 1,
    dependsOn: [],
    risk: meta.risk,
    preview: 'description',
    recovery: meta.recoverable ? 'undo' : 'none',
    targetIds: targets(kind, args),
    before: creating ? 'new' : 'existing',
    after: meta.id,
  }
  return success({
    diff,
    kind,
    version,
    draft,
    before,
    after,
    restore,
    batch,
    owner: owner(context),
    expires: input?.until ?? now + 600000,
  })
}
