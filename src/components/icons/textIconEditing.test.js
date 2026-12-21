import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as textIcon from '../../lib/textIcon.ts'
import * as textColors from '../../lib/textIconColor.ts'
import * as dialogState from './addIconDialogState.ts'

const require = createRequire(import.meta.url)
function load(file, modules) {
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const exports = {}
  runInNewContext(code, {
    exports,
    require: name => {
      assert.ok(name in modules, `Unexpected module: ${name}`)
      return modules[name]
    },
  })
  return exports
}

function createTextDraftRenderer(draft = null) {
  const cells = []
  let cursor = 0
  const initial = dialogState.createAddIconDialogInitialState(draft)
  const { useTextIconDraft } = load('./useTextIconDraft.ts', {
    react: {
      useState: initial => {
        const index = cursor++
        if (!(index in cells)) cells[index] = initial
        return [
          cells[index],
          next => {
            cells[index] = next
          },
        ]
      },
      useMemo: compute => compute(),
    },
    '../../lib/textIcon': {
      ...textIcon,
      createTextIconDataUri: (text, background, _size, color, outline) => {
        assert.equal(background, 'none')
        assert.equal(outline, false)
        return `${text}/${background}/${color}`
      },
    },
    './addIconDialogState': dialogState,
  })
  return (effectiveName = '') => {
    cursor = 0
    return useTextIconDraft(initial, effectiveName)
  }
}

const original = {
  displayName: '原图',
  targetPath: 'C:/Test/original.exe',
  launchArguments: '',
  workingDirectory: '',
  customIconPath: '',
  iconSource: 'text',
  iconText: '原图',
  iconTextColor: 'white',
  iconArtworkBase64: 'original-crop',
}

test('automatic text follows the effective name, including after a crop or color change', () => {
  const render = createTextDraftRenderer()
  assert.equal(render().iconText, 'D')
  assert.equal(render('  中文🔎资料库应用  ').iconText, '中文🔎资料库')
  assert.equal(render('Editor').textIconPreview, 'Editor/none/black')
  render('Editor').setEditedTextIconPreview('crop')
  assert.equal(render('Editor Pro').textIconPreview, 'crop')
  assert.equal(render('example.org').textIconPreview, 'exampl/none/black')
  render('example.org').changeTextColor('white')
  assert.equal(render('网页标题').textIconPreview, '网页标题/none/white')
  assert.equal(render('网页标题').iconTextCustomized, false)
})

test('manual text, even when cleared or identical to a default, takes precedence until reset', () => {
  const render = createTextDraftRenderer()
  render('Domain').changeText('')
  assert.equal(render('异步网页标题').iconText, '')
  assert.equal(render('异步网页标题').iconTextCustomized, true)
  render('异步网页标题').changeText('D')
  assert.equal(render('New').iconText, 'D')
  render('New').changeText('New')
  assert.equal(render('Next').iconText, 'New')
  render('Next').reset()
  assert.equal(render('Next').iconText, 'Next')
})

test('reopening preserves saved text including blanks and only relinks automatic drafts', () => {
  for (const iconText of ['', 'D', '原图']) {
    const render = createTextDraftRenderer({ ...original, iconText, currentIconBase64: 'current' })
    assert.equal(render('新名称').iconText, iconText)
    assert.equal(render('新名称').textIconPreview, 'original-crop')
  }
  const render = createTextDraftRenderer({ ...original, iconTextCustomized: false })
  assert.equal(render('原图').textIconPreview, 'original-crop')
  assert.equal(render('重命名').textIconPreview, '重命名/none/white')
  const target = createTextDraftRenderer({ ...original, iconSource: 'target', iconText: '' })
  assert.equal(target('拖入目标').iconText, '拖入目标')
})

test('text edits and color switches regenerate artwork; restoring current resets the original color and crop', () => {
  const render = createTextDraftRenderer(original)
  assert.equal(render().textIconPreview, 'original-crop')
  render().changeTextColor('black')
  assert.equal(render().textIconPreview, '原图/none/black')
  render().changeText(' 长文字123456 ')
  assert.equal(render().iconText, '长文字123')
  assert.equal(render().iconTextColor, 'black')
  render().setEditedTextIconPreview('new-crop')
  assert.equal(render().textIconPreview, 'new-crop')
  render().changeTextColor('white')
  assert.equal(render().textIconPreview, '长文字123/none/white')
  render().restore()
  assert.equal(render().iconTextColor, 'white')
  assert.equal(render().textIconPreview, 'original-crop')
  render().reset()
  assert.equal(render().textIconPreview, 'D/none/black')
})

test('text color controls are two labelled native radios with selection and disabled semantics', () => {
  const { TextIconColorPicker } = load('./TextIconColorPicker.tsx', {
    react: { useId: () => 'text-color' },
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/lib/i18n': { translate: text => text },
    '@/lib/textIconColor': textColors,
  })
  let selected
  const props = {
    value: 'white',
    disabled: false,
    onChange: value => {
      selected = value
    },
  }
  const tree = TextIconColorPicker(props)
  assert.equal(tree.type, 'fieldset')
  assert.equal(tree.props.children[0].props.children, '文字颜色')
  const labels = tree.props.children[1]
  const inputs = labels.map(label => label.props.children[0])
  assert.deepEqual(
    Array.from(inputs, input => input.props.type),
    ['radio', 'radio']
  )
  assert.deepEqual(
    Array.from(inputs, input => input.props.checked),
    [false, true]
  )
  assert.equal(inputs[0].props.name, inputs[1].props.name)
  assert.deepEqual(
    Array.from(labels, label => label.props.children[1].props.children[1]),
    ['黑色', '白色']
  )
  inputs[0].props.onChange()
  assert.equal(selected, 'black')
  assert.equal(TextIconColorPicker({ ...props, disabled: true }).props.disabled, true)
})
