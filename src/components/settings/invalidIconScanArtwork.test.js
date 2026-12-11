import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveInvalidIconArtwork } from './invalidIconScanArtwork.ts'

const invalidEntry = overrides => ({
  id: 'missing-app',
  name: 'Missing app',
  path: 'C:\\Apps\\missing.lnk',
  target_path: 'C:\\Apps\\missing.exe',
  reason: 'entry_missing',
  hidden: false,
  ...overrides,
})

const cachedIcon = overrides => ({
  id: 'missing-app',
  name: 'Missing app',
  path: 'C:\\Apps\\missing.lnk',
  target_path: 'C:\\Apps\\missing.exe',
  shell_path: 'C:\\Apps\\missing.lnk',
  launch_arguments: '',
  working_directory: '',
  custom_icon_path: '',
  icon_base64: 'data:image/png;base64,cached-icon',
  icon_source: 'target',
  icon_color: '',
  icon_text: '',
  icon_text_color: '',
  item_type: 'shortcut',
  origin: 'import',
  hidden: false,
  ...overrides,
})

test('keeps cached artwork when the source entry no longer exists', () => {
  const result = resolveInvalidIconArtwork(invalidEntry(), cachedIcon())

  assert.equal(result.path, 'C:\\Apps\\missing.lnk')
  assert.equal(result.icon_base64, 'data:image/png;base64,cached-icon')
})

test('uses the already-resolved custom icon artwork from the normal manager row', () => {
  const result = resolveInvalidIconArtwork(
    invalidEntry(),
    cachedIcon({ icon_source: 'custom', custom_icon_path: 'C:\\Icons\\custom.ico' })
  )

  assert.equal(result.icon_source, 'custom')
  assert.equal(result.icon_base64, 'data:image/png;base64,cached-icon')
})

test('uses an empty source for rows without cached art or after image loading fails', () => {
  assert.equal(resolveInvalidIconArtwork(invalidEntry()).icon_base64, '')
  assert.equal(
    resolveInvalidIconArtwork(invalidEntry(), cachedIcon(), 'data:image/png;base64,cached-icon')
      .icon_base64,
    ''
  )
})
