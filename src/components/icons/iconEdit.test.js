import test from 'node:test'
import assert from 'node:assert/strict'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { loadIconEditDraft, saveIconEdit } from './iconEdit.ts'

const icon = {
  id: 'stable-id',
  name: 'Original',
  path: 'C:/Apps/entry.lnk',
  target_path: 'C:/Apps/target.exe',
  is_direct_shortcut: true,
  item_type: 'shortcut',
  icon_base64: 'thumbnail://display-only',
  icon_source: 'custom',
  custom_icon_path: 'old.png',
  launch_arguments: '--profile work',
}

function setup(t, invoke) {
  globalThis.window = {}
  mockIPC(invoke)
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
}

test('hidden edits read original artwork and save a new name and cropped image in place', async t => {
  const calls = []
  setup(t, async (command, args) => {
    calls.push(command)
    assert.equal(args.access, 'grant')
    if (command === 'get_icon_edit_source') {
      assert.equal(args.id, icon.id)
      return 'data:image/png;base64,original'
    }
    assert.equal(args.input.id, icon.id)
    assert.equal(args.input.displayName, 'Updated')
    assert.equal(args.input.launchArguments, icon.launch_arguments)
    assert.equal(args.input.customIconPath, 'new.png')
    assert.equal(args.input.generatedIconBase64, 'data:image/png;base64,cropped')
    assert.equal(args.input.iconSource, 'custom')
    assert.equal('hidden' in args.input, false)
    assert.equal('currentIconBase64' in args.input, false)
  })
  const draft = await loadIconEditDraft(icon, undefined, 'grant')
  assert.equal(draft.targetPath, icon.path)
  assert.equal(draft.currentIconBase64, 'data:image/png;base64,original')
  await saveIconEdit(
    icon.id,
    {
      ...draft,
      displayName: 'Updated',
      customIconPath: 'new.png',
      generatedIconBase64: 'data:image/png;base64,cropped',
    },
    'grant'
  )
  assert.deepEqual(calls, ['get_icon_edit_source', 'update_icon_entry'])
})

test('denied hidden reads reject stale data while regular icons retain their edit fallback', async t => {
  setup(t, async (command, args) => {
    if (command === 'get_icon_edit_source') throw new Error('hidden_icons_locked')
    assert.equal(command, 'update_icon_entry')
    assert.equal(args.access, undefined)
    assert.equal(args.input.iconText, 'ABC')
    assert.equal(args.input.iconTextColor, 'white')
  })
  const inline = { ...icon, icon_base64: 'data:image/png;base64,inline' }
  await assert.rejects(loadIconEditDraft(inline, undefined, 'old'), /hidden_icons_locked/)
  const draft = await loadIconEditDraft(inline, 'Alias')
  assert.equal(draft.currentIconBase64, inline.icon_base64)
  assert.equal(draft.displayName, 'Alias')
  await saveIconEdit(icon.id, {
    ...draft,
    iconSource: 'text',
    iconText: 'ABC',
    iconTextColor: 'white',
  })
})
