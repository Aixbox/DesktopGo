import type { LayoutLibraryScope, LayoutVersionMeta } from '../../../layout-library/layoutLibrary'
import type { OperationContext } from '../../contracts'

/** No names, thumbnails, icon IDs, grants or payloads are sent to another window. */
export type LibraryContext = Pick<
  OperationContext,
  'layoutMode' | 'containerId' | 'selectedIds'
> & {
  source: 'library'
  versionRevision: number
}
export function libraryContext(
  scope: LayoutLibraryScope,
  version: LayoutVersionMeta
): LibraryContext {
  if (scope !== version.scope) throw new Error('Layout mode mismatch')
  return {
    source: 'library',
    layoutMode: scope,
    containerId: `library:${scope}`,
    selectedIds: [version.id],
    versionRevision: version.revision,
  }
}
