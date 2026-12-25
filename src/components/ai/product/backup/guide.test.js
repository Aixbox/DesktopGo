import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { backupEntries } from './flow.ts'
import { backupFlowMessages } from './messages.ts'

const require = createRequire(import.meta.url)
const { outputText } = ts.transpileModule(
  readFileSync(new URL('./BackupGuide.tsx', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2021,
    },
  }
)

test('OPS-01 bilingual UI explains ZIP privacy, exposes only settings navigation outside trusted window', () => {
  for (const language of ['zh', 'en']) {
    const deps = {
      './flow': { backupEntries },
      './messages': { backupFlowMessages },
      '../../../ui/button': { Button: 'button' },
      '../../../../lib/i18n/context': { useI18n: () => ({ language }) },
    }
    const view = {}
    new Function('require', 'exports', outputText)(key => deps[key] ?? require(key), view)
    const render = unavailableReason =>
      renderToStaticMarkup(
        createElement(view.BackupGuide, {
          status: { paged: { auto: 6, saved: 3 }, scroll: null, unavailableReason },
          onVerify: assert.fail,
          onNavigate: assert.fail,
        })
      )
    const guide = render('settings-required')
    assert.match(guide, language === 'zh' ? /AI 密钥/ : /AI keys/)
    assert.match(guide, language === 'zh' ? /本人恢复/ : /Restore personally in Settings/)
    assert.match(guide, language === 'zh' ? /自动 6/ : /Automatic 6/)
    const create = language === 'zh' ? /创建并校验完整备份/ : /Create and verify full backup/
    assert.doesNotMatch(guide, create)
    assert.match(render(null), create)
    assert.doesNotMatch(render(null), /确认恢复并重启|Restore and restart/)
  }
})
