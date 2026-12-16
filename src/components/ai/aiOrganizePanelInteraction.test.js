import test from 'node:test'
import assert from 'node:assert/strict'

import { resolveAiOrganizeComposerKeyAction } from './aiOrganizePanelInteraction.ts'
import { EN_AI_MESSAGES } from '../../lib/i18n/aiMessages.ts'
import { renderModule } from './renderAiTestModule.js'

const keyInput = overrides => ({
  key: 'Enter',
  ctrlKey: false,
  shiftKey: false,
  isComposing: false,
  composerValue: 'Organize my work apps',
  hasComposerCommand: false,
  ...overrides,
})

test('sends ordinary and Ctrl+Enter input', () => {
  assert.equal(resolveAiOrganizeComposerKeyAction(keyInput()), 'send')
  assert.equal(resolveAiOrganizeComposerKeyAction(keyInput({ ctrlKey: true })), 'send')
})

test('keeps Shift+Enter, composing Enter, and other keys at their defaults', () => {
  assert.equal(resolveAiOrganizeComposerKeyAction(keyInput({ shiftKey: true })), 'default')
  assert.equal(resolveAiOrganizeComposerKeyAction(keyInput({ isComposing: true })), 'default')
  assert.equal(resolveAiOrganizeComposerKeyAction(keyInput({ key: 'Escape' })), 'default')
})

test('removes an empty composer command on Backspace', () => {
  assert.equal(
    resolveAiOrganizeComposerKeyAction(
      keyInput({ key: 'Backspace', composerValue: '', hasComposerCommand: true })
    ),
    'remove-command'
  )
})

test('quick prompts send the full grid instructions and offer refinement only for a preview', () => {
  let english = false
  const model = renderModule('./aiOrganizePanelModel.ts', {
    '@/lib/i18n': { translate: text => (english ? EN_AI_MESSAGES[text] : text) },
  })
  const { AiOrganizeSuggestions } = renderModule('./AiOrganizeSuggestions.tsx', {
    './aiOrganizePanelModel': model,
    '@/components/chat/PromptSuggestion': { PromptSuggestion: 'div' },
  })
  const sent = []
  const suggestions = () =>
    AiOrganizeSuggestions({ onSelectPreset: (prompt, title) => sent.push({ prompt, title }) }).props
  const cards = suggestions()
  assert.deepEqual(
    Array.from(cards.items, item => item.key),
    ['layout', 'balanced', 'work', 'compact', 'allFolders']
  )
  for (const item of cards.items) cards.onSelect(item)
  assert.equal(sent[0].title, '只美化排版')
  assert.match(sent[0].prompt, /保留分组.*固定栏/)
  assert.match(sent[2].prompt, /首屏.*相邻/)
  const allFolders = sent.find(item => item.title === '全部归入文件夹')
  assert.match(allFolders.prompt, /按分类.*网格中的所有图标.*文件夹.*保留固定栏/)
  assert.match(allFolders.prompt, /逐页.*复查所有页面.*补齐遗漏/)
  const preview = model.getPromptPresets(true)
  assert.deepEqual(
    preview.filter(item => item.key !== 'refine'),
    cards.items
  )
  assert.match(preview.find(item => item.key === 'refine').prompt, /当前预览.*手动调整/)
  for (const item of preview) {
    for (const goal of ['网格', '对齐', '复查', '预览']) assert.ok(item.prompt.includes(goal))
  }
  assert.match(model.getEditPrompt(), /手动调整/)

  english = true
  const translated = suggestions()
  translated.onSelect(translated.items[0])
  assert.match(sent.at(-1).prompt, /Keep groups.*grid/)
  translated.onSelect(translated.items.find(item => item.key === 'allFolders'))
  assert.match(sent.at(-1).prompt, /every grid icon.*folders by category.*Preserve the Dock/)
  assert.match(model.getEditPrompt(), /manual edits/)
  for (const { title, description, prompt } of model.getPromptPresets(true)) {
    for (const field of [title, description, prompt]) assert.match(field, /^[A-Z]/)
  }
})
