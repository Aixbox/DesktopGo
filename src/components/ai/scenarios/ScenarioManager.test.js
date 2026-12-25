import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { registerHooks } from 'node:module'
import { renderModule } from '../renderAiTestModule.js'
import { preferenceMessages } from '../preferences/messages.ts'
import { searchMessages } from '../product/search/messages.ts'
import { describeSetting } from '../settings/catalog.ts'
import { preferenceTopics } from '../agentMemory.ts'
registerHooks({
  resolve(name, context, next) {
    if (name === '@/lib/i18n')
      return { url: 'data:text/javascript,export const translate=s=>s', shortCircuit: true }
    return next(name, context)
  },
})
const scenarios = await import('./index.ts')
const options = await import('../product/search/options.ts')
for (const language of ['zh', 'en'])
  test(`PRO-01 ${language}: read-only scenario manager labels and excluded fields`, () => {
    const { ScenarioManager } = renderModule(
      './scenarios/ScenarioManager.tsx',
      {
        react: React,
        '../../../lib/i18n/language': { getCurrentLanguage: () => language },
        '../../ui/button': { Button: 'button' },
        '../agentMemory': { preferenceTopics },
        '../preferences/messages': { preferenceMessages },
        '../product/search/messages': { searchMessages },
        '../product/search/options': options,
        '../settings/catalog': { describeSetting },
        './index': scenarios,
      },
      { AbortController }
    )
    const html = renderToStaticMarkup(
      React.createElement(ScenarioManager, {
        context: { source: 'scene', mode: 'suggest' },
        service: {},
      })
    )
    const t = scenarios.scenarioMessages[language]
    for (const text of [
      t.title,
      t.layout,
      t.rules,
      t.hint,
      t.save,
      t.copy,
      t.compare,
      t.preview,
      searchMessages[language].matchCase,
    ])
      assert.ok(html.includes(text), text)
    assert.match(html, /<fieldset[^>]*disabled/)
    const field = language === 'zh' ? 'name' : 'englishName'
    for (const key of [
      'launchpadShortcut',
      'deleteIconSourceFile',
      'moveDroppedFiles',
      'searchShortcut',
    ])
      assert.ok(!html.includes(describeSetting(key)[field]))
  })
