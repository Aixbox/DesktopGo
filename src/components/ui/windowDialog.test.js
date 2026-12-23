import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import postcss from 'postcss'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')

test('each independent window layer uses the same viewport inset and a single rounded clip', () => {
  const sheet = postcss.parse(read('../../styles/window-frame.css'))
  const values = (selector, property) => {
    const result = []
    sheet.walkDecls(property, decl => {
      if (decl.parent.selectors?.includes(selector)) result.push(decl.value)
    })
    return result
  }
  for (const selector of ['#root', '.window-portal-overlay']) {
    assert.deepEqual(values(selector, 'position'), ['fixed'])
    assert.deepEqual(values(selector, 'inset'), ['var(--window-shadow-inset)'])
    assert.deepEqual(values(selector, 'border-radius'), [])
  }
  for (const selector of [
    '#root',
    'body > .window-portal-overlay',
    'dialog.window-portal-overlay',
  ]) {
    assert.deepEqual(values(selector, 'clip-path'), [
      'inset(0 round var(--radius-2xl))',
      'var(--window-corner-clip)',
    ])
  }
  // Portals inside a top-layer editor or #root already have a clipping ancestor.
  assert.deepEqual(values('.window-portal-overlay', 'clip-path'), [])
  assert.deepEqual(values('dialog.window-portal-overlay::backdrop', 'background'), ['transparent'])
  for (const dialog of [
    'dialog.window-portal-overlay[data-hidden-folder]',
    'dialog.window-portal-overlay.launchpad-drawer-overlay',
  ]) {
    assert.deepEqual(values(dialog, 'clip-path'), ['none'])
    assert.deepEqual(values(dialog, 'overflow'), ['hidden'])
    assert.deepEqual(values(dialog, 'border-radius'), ['var(--window-corner-radius)'])
    assert.deepEqual(values(dialog, 'corner-shape'), ['round', 'var(--ui-corner-shape)'])
  }
  const hitArea = 'dialog[data-hidden-folder] > [data-folder-modal]'
  assert.deepEqual(values(hitArea, 'border-radius'), ['inherit'])
  assert.deepEqual(values(hitArea, 'corner-shape'), ['inherit'])
  assert.deepEqual(values('body', 'clip-path'), [])
  assert.deepEqual(values('body::before', 'box-shadow'), ['var(--window-edge-shadow)'])

  // Both the compact and expanded bar clip content and cast a shadow from the same box.
  const companion = 'body:has(.file-dialog-search)'
  const frame = companion + ' #root'
  assert.deepEqual(values(companion + '::before', 'content'), ['none'])
  assert.deepEqual(values(frame, 'top'), ['0'])
  assert.deepEqual(values(frame, 'clip-path'), ['none'])
  assert.deepEqual(values(frame, 'border-radius'), ['var(--radius-field)'])
  assert.deepEqual(values(frame, 'box-shadow'), ['var(--window-edge-shadow)'])
  assert.deepEqual(values('#root', 'overflow'), ['hidden'])
})

function renderDialog(file, name, props) {
  const body = {}
  const modules = {
    react: {
      useRef: current => ({ current }),
      useState: value => [value, () => {}],
      useId: () => 'id',
      useEffect() {},
      useLayoutEffect() {},
    },
    'react/jsx-runtime': jsx,
    'react-dom': {
      createPortal(node, container) {
        assert.equal(container, body)
        return node
      },
    },
    '@/lib/i18n': { translate: message => message },
    '@/lib/hiddenIcons': { hiddenIcons: { lock() {}, snapshot: () => ({}) } },
    '../ui/toast': { useToast: () => ({}) },
    '../icons/useTextIconDraft': { useTextIconDraft: () => ({}) },
  }
  const { outputText } = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  })
  const exports = {}
  runInNewContext(outputText, { exports, document: { body }, require: key => modules[key] ?? {} })
  return exports[name](props)
}

test('dialogs paint both the scrim and the panel shadow inside the frame', () => {
  const crop = renderDialog('../settings/BackgroundCropDialog.tsx', 'BackgroundCropDialog', {})
  const entry = renderDialog('../hidden-icons/HiddenEntryEditor.tsx', 'default', { initial: {} })
  const password = renderDialog('../hidden-icons/PasswordDialog.tsx', 'PasswordDialog', {
    prompt: 'unlock',
  })
  const rename = renderDialog('../launchpad/DropMoveRenameDialog.tsx', 'DropMoveRenameDialog', {
    suggestedName: 'demo',
  })
  for (const layer of [crop, password, rename, entry]) {
    assert.match(layer.props.className, /window-portal-overlay/)
    assert.match(layer.props.className, /bg-black\//)
    assert.doesNotMatch(layer.props.className, /shadow-|backdrop:bg-/)
    assert.ok(!layer.props.className.split(/\s+/).includes('inset-0'))
    const panel = layer === entry ? layer.props.children[0] : layer.props.children
    assert.match(panel.props.className, /shadow-/)
    if (layer === crop) assert.equal(panel.props.role, 'dialog')
    else {
      assert.equal(layer.type, 'dialog')
      assert.equal(panel.type, 'form')
    }
  }
})
