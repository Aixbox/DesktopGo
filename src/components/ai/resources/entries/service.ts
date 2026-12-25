import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { buildIconEditDraft } from '../../../icons/iconEdit'
import { libraryTarget, type EntryKind } from './catalog'
import type { AddIconDialogDraft } from '../../../icons/addIconDialogState'
import type { DesktopIcon } from '../../../../types'
import { createTextIconDataUri } from '../../../../lib/textIcon'
import type { ActionDiff } from '../../plans'
import type { PlanRef } from '../../contracts'

export type Draft = AddIconDialogDraft
export interface Library {
  changed: DesktopIcon[]
  managed_versions: Record<string, string>
}
export interface Receipt extends PlanRef {
  diff: ActionDiff
  caller: string
  callId: string
  id: string
  version: string
  // Store only the overwritten display fields. Never persist launch options or file selections.
  restore: Partial<
    Pick<
      Draft,
      | 'displayName'
      | 'iconSource'
      | 'iconText'
      | 'iconColor'
      | 'iconTextColor'
      | 'generatedIconBase64'
      | 'websiteIconBase64'
      | 'customIconPath'
    >
  > | null
}
export interface EntryServices {
  read(
    id: string,
    purpose?: 'edit' | 'remove' | 'version' | 'check',
    field?: EntryKind
  ): Promise<Library>
  draft(icon: DesktopIcon): Promise<Draft>
  pick(directory: boolean, artwork?: boolean): Promise<string[]>
  render(text: string): string
  create(
    input: Draft,
    expected: string
  ): Promise<{
    managed_id: string
    managed_version: string
    managed_library: string
    duplicate_count: number
  }>
  update(id: string, input: Draft, expected: string): Promise<string>
  remove(id: string, expected: string): Promise<number>
  receipt(key: string, write?: Receipt | null): Promise<Receipt | undefined>
}
function guard(expectedVersion: string) {
  if (!/^[a-f0-9]{64}$/.test(expectedVersion)) throw new Error('entry-conflict')
  return { aiManaged: true, expectedVersion }
}
// Match saveIconEdit's native input. Never pass a preview/thumbnail as source art.
function fields(d: Draft) {
  return {
    displayName: d.displayName,
    targetPath: d.targetPath,
    workingDirectory: d.workingDirectory,
    launchArguments: d.launchArguments,
    customIconPath: d.customIconPath,
    websiteIconBase64: d.websiteIconBase64 ?? '',
    generatedIconBase64: d.generatedIconBase64 ?? '',
    iconSource: d.iconSource ?? 'target',
    iconColor: d.iconColor ?? 'none',
    iconText: d.iconText ?? '',
    iconTextColor: d.iconTextColor ?? '',
  }
}
export const desktopEntries: EntryServices = {
  read: (id, purpose = 'version', field) =>
    invoke('get_icons', {
      iconSize: 64,
      managedVersions:
        id === libraryTarget
          ? { purpose: 'baseline' }
          : { purpose, id, ...(field ? { field } : {}) },
    }),
  draft: async icon => buildIconEditDraft(icon, icon.icon_base64),
  async pick(directory, artwork) {
    const paths = await open({
      multiple: !directory && !artwork,
      directory,
      filters: artwork
        ? [{ name: 'Icon', extensions: ['ico', 'png', 'jpg', 'jpeg', 'webp'] }]
        : undefined,
    })
    return paths ? (Array.isArray(paths) ? paths : [paths]) : []
  },
  render: text => createTextIconDataUri(text, 'ocean'),
  create: (d, version) =>
    invoke('create_icon_entry', {
      ...guard(version),
      input: { ...fields(d), origin: 'import', moveSourceFile: false },
    }),
  update: (id, d, version) =>
    invoke('update_icon_entry', { ...guard(version), input: { id, ...fields(d) } }),
  remove: (id, version) =>
    invoke('delete_icons', { ...guard(version), targets: [{ id }], preserveSourceFiles: true }),
  receipt(key, write) {
    return new Promise((resolve, reject) => {
      const openDb = indexedDB.open('desktopgo-entry-undo-v1', 1)
      openDb.onupgradeneeded = () => openDb.result.createObjectStore('receipts')
      openDb.onerror = () => reject(openDb.error)
      openDb.onsuccess = () => {
        const db = openDb.result
        const tx = db.transaction('receipts', write === undefined ? 'readonly' : 'readwrite')
        const store = tx.objectStore('receipts')
        const op =
          write === undefined
            ? store.get(key)
            : write === null
              ? store.delete(key)
              : store.put(write, key)
        tx.oncomplete = () => {
          db.close()
          resolve(write === undefined ? op.result : undefined)
        }
        tx.onabort = () => {
          db.close()
          reject(tx.error)
        }
      }
    })
  },
}
