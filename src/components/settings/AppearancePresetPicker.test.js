import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsxRuntime from 'react/jsx-runtime'
import ts from 'typescript'
import * as policy from '../../lib/appearancePolicy.ts'
import * as presets from '../../lib/appearancePresets.ts'

const source = readFileSync(new URL('./AppearancePresetPicker.tsx', import.meta.url), 'utf8')
const modules = {
  react: { useId: () => 'test-presets' },
  'react/jsx-runtime': jsxRuntime,
  'lucide-react': { ArrowRight: 'arrow', Check: 'check', Search: 'search' },
  '@/lib/appearancePolicy': policy,
  '@/lib/appearancePresets': presets,
  '@/lib/i18n': { translate: message => message },
  '@/lib/utils': { cn: (...classes) => classes.filter(Boolean).join(' ') },
}
const exports = {}
runInNewContext(
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText,
  { exports, require: name => modules[name] }
)

const [light, dark] = presets.BUILTIN_APPEARANCE_PRESETS.map(preset => preset.profile)

function renderPicker(overrides = {}) {
  const tree = exports.AppearancePresetPicker({
    original: light,
    current: light,
    saving: false,
    disabled: false,
    ...overrides,
  })
  assert.equal(tree.props.role, 'radiogroup')
  return tree.props.children.map(label => label.props.children[0].props)
}

test('the original is first and only one option is checked when two profiles match', () => {
  let selected
  const options = renderPicker({ onSelect: profile => (selected = profile) })
  assert.equal(options.length, 6)
  assert.ok(options.every(option => option.type === 'radio' && option.name === options[0].name))
  assert.equal(options.filter(option => option.checked).length, 1)
  assert.equal(options[0]['aria-label'], '原有外观')
  assert.equal(options[0].checked, true)
  options[2].onChange()
  assert.equal(selected, dark)
  options[0].onChange()
  assert.equal(selected, light)
})

test('saving leaves the selected radio focusable and manual edits clear the selection', () => {
  const saving = renderPicker({ current: dark, saving: true })
  assert.equal(saving.filter(option => !option.disabled).length, 1)
  assert.equal(saving.find(option => !option.disabled).checked, true)
  const edited = renderPicker({ current: { ...dark, accentColor: '#fedcba' } })
  assert.ok(edited.every(option => !option.checked && !option.disabled))
  assert.ok(renderPicker({ disabled: true }).every(option => option.disabled))
})
