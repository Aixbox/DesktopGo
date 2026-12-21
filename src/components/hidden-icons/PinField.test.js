import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'
import * as hiddenIcons from '../../lib/hiddenIcons.ts'
import * as utils from '../../lib/utils.ts'

const { outputText } = ts.transpileModule(
  readFileSync(new URL('./PinField.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }
)

function field() {
  let state, rejected
  const modules = {
    react: {
      useState: initial => [
        state ?? initial,
        next => {
          state = next
        },
      ],
    },
    'react/jsx-runtime': jsx,
    '@/lib/i18n': { translate: label => label },
    '@/lib/hiddenIcons': hiddenIcons,
    '@/lib/utils': utils,
  }
  const exports = {}
  runInNewContext(outputText, { exports, require: name => modules[name] })
  function render() {
    const label = exports.PinField({
      name: 'password',
      onEdit: invalid => {
        rejected = invalid
      },
    })
    const [input, row] = label.props.children[1].props.children
    assert.equal(input.type, 'input')
    assert.equal(input.props.type, 'password')
    assert.equal(input.props.inputMode, 'numeric')
    assert.equal(row.props['aria-hidden'], 'true')
    assert.equal(row.props.children.length, 6)
    return { input: input.props, cells: row.props.children }
  }
  const target = { value: '' }
  return {
    type(value) {
      target.value = value
      target.selectionStart = target.selectionEnd = value.length
      render().input.onChange({ currentTarget: target })
    },
    paste(text) {
      let prevented = false
      render().input.onPaste({
        currentTarget: target,
        clipboardData: { getData: () => text },
        preventDefault: () => {
          prevented = true
        },
      })
      assert.ok(prevented)
    },
    check(expected, invalid = false) {
      assert.ok(target.value === expected)
      assert.equal(rejected, invalid)
      const { cells } = render()
      const dots = cells.filter(cell =>
        cell.props.children?.props.className.includes('bg-foreground')
      )
      assert.equal(dots.length, expected.length)
      assert.ok(dots.every(dot => !dot.props.children.props.children))
    },
  }
}

test('one password input masks digits in six cells through typing, backspace and re-entry', () => {
  const input = field()
  for (const value of ['0', '01', '012', '01', '', '000012']) {
    input.type(value)
    input.check(value)
  }
  for (const invalid of ['0123456', '123 45', '１２３', '0a']) {
    input.type(invalid)
    input.check('', true)
  }
})

test('a paste replaces the whole field or rejects the entire payload, including newlines', () => {
  const input = field()
  for (const invalid of ['1234567', '123456\n', ' 123456', '12a345', '12345', '１２３４５６']) {
    input.type('00')
    input.paste('001234')
    input.check('001234')
    input.paste(invalid)
    input.check('', true)
  }
})
