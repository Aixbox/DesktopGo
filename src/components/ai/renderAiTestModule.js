import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

export function renderModule(file, modules, globals = {}) {
  const exports = {}
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const dependencies = {
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/lib/i18n': { translate: text => text },
    ...modules,
  }
  runInNewContext(code.outputText, { exports, require: name => dependencies[name], ...globals })
  return exports
}
