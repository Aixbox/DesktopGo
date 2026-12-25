import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { decide } from './evidence.ts'
import { F3 } from '../contracts/tests/fixtures.ts'

const require = createRequire(import.meta.url)
const compiled = ts.transpileModule(
  readFileSync(new URL('./WebEvidence.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
    },
  }
)
const view = {}
new Function('require', 'exports', compiled.outputText)(
  path => (path === './evidence' ? { decide } : require(path)),
  view
)

test('Trusted consent and evidence controls render in both languages without opening a link', () => {
  const task = {
    consent: () => ({ ...F3.consent, provider: 'Exa (api.exa.ai)' }),
    progress: () => [{ queryId: 'web1', state: 'pending' }],
    remaining: () => [],
    reviewList: () => [{ objectId: 'dbgate', name: 'DbGate' }],
    evidence: () => [F3.trusted],
  }
  for (const english of [true, false]) {
    const markup = renderToStaticMarkup(
      createElement(view.WebEvidence, {
        task,
        english,
        categories: [{ id: 'dev', name: 'Tools', destinationId: 'database' }],
        onOpenSource: assert.fail,
        onRemember: assert.fail,
        onDraft: assert.fail,
      })
    )
    assert.match(markup, /Exa \(api.exa.ai\)/)
    assert.match(markup, /DBeaver 软件用途/)
    assert.match(markup, /DbGate/)
    assert.match(markup, english ? /Official root domain/ : /官网主域名/)
    assert.match(markup, english ? /Verify public app locally/ : /核实公开软件/)
    assert.match(markup, /<button type="button" disabled=""/)
    assert.match(markup, /type="checkbox"/)
    assert.match(markup, english ? /Allow selected once/ : /仅允许所选查询/)
    assert.match(markup, english ? /Remember category/ : /记住此分类/)
    assert.match(markup, /https:\/\/dbeaver.io\//)
    assert.doesNotMatch(markup, /href=|<iframe/)
    assert.equal((markup.match(/<article/g) ?? []).length, 2)
  }
})
