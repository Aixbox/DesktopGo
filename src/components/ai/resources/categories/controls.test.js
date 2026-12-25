import test from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { renderModule } from '../../renderAiTestModule.js'
import { categoryMessages } from './messages.ts'
import { fixture } from './fixture.js'

const { CategoryDraftForm, CategoryChanges, VisibilityChooser } = renderModule(
  './resources/categories/CategoryControls.tsx',
  {
    react: React,
    './messages': { categoryMessages },
    '../../../ui/button': { Button: 'button' },
    '../../../ui/input': { Input: 'input' },
    '../../../hidden-icons/useHiddenAccess': { useHiddenAccess: () => ({}) },
  }
)
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props))

test('RES-03: bilingual local previews show actual before/after, selection limits and locked chooser only', async () => {
  const f = fixture()
  const draft = await f.run({ op: 'correct', category: '休闲', ids: ['steam'] })
  const patch = f.service.details(draft.value.id, f.context)
  for (const language of ['zh', 'en']) {
    const t = categoryMessages[language]
    const form = render(CategoryDraftForm, { language, selectedIds: [], onDraft: assert.fail })
    assert.match(form, /disabled/)
    assert.ok(form.includes(t.merge) && form.includes(t.restore))
    const preview = render(CategoryChanges, { patch, language })
    assert.ok(
      preview.includes(t.rules) &&
        preview.includes('Steam') &&
        preview.includes('游戏') &&
        preview.includes('休闲')
    )
    const chooser = render(VisibilityChooser, {
      language,
      hide: false,
      allowedIds: ['secret'],
      onSelect: assert.fail,
    })
    assert.ok(
      chooser.includes(t.verify) &&
        !chooser.includes('secret') &&
        !chooser.includes('Synthetic Private')
    )
  }
})
