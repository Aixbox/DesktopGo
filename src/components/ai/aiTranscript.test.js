import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { createAiReplyStream } from './aiReplyStream.ts'
import * as agentContext from './agentContext.ts'
import * as interaction from './aiOrganizePanelInteraction.ts'
import * as toolLabels from '../chat/toolLabels.ts'
import { renderModule } from './renderAiTestModule.js'

const require = createRequire(import.meta.url)

test('heading-only provider summaries display as optional points and preserve the original wording', () => {
  const markdown = renderModule('./AiMarkdown.tsx', {
    'react-markdown': { default: ReactMarkdown },
    'remark-gfm': { default: remarkGfm },
  })
  const { ChainOfThought } = renderModule('../chat/ChainOfThought.tsx', {
    react: require('react'),
    'lucide-react': require('lucide-react'),
    '../ai/AiMarkdown': markdown,
    './TextShimmer': { TextShimmer: 'span' },
    '@/lib/i18n': { translate: (text, params) => text.replace('{count}', params?.count ?? '') },
  })
  const text =
    '**Resolving duplicate grid key placement**\n\n**Calculating unique key layouts per row**'
  const render = props => renderToStaticMarkup(createElement(ChainOfThought, { text, ...props }))
  assert.match(render({ streaming: true }), /aria-expanded="false".*思考中.*2 个要点/)
  assert.match(render({ streaming: true, text: text.slice(0, -4) }), /aria-expanded="false"/)
  const expanded = render({ defaultOpen: true })
  assert.match(expanded, /思考摘要.*<li>Resolving duplicate grid key placement<\/li>/)
  assert.match(expanded, /<li>Calculating unique key layouts per row<\/li>/)
  assert.doesNotMatch(expanded, /\*\*|overflow-y-auto/)
  const mixed = render({ streaming: true, text: '**调整布局**\n\n检查第 2 页。' })
  assert.match(mixed, /<strong>调整布局<\/strong>/)
  assert.match(mixed, /检查第 2 页。/)
  assert.doesNotMatch(mixed, /个要点/)
  assert.equal(render({ text: ' ' }), '')
})

function mountTranscript() {
  const handlers = new Map()
  let resize, dispose, selected, button
  let pos = 0
  const view = {
    firstElementChild: {},
    scrollHeight: 800,
    clientHeight: 300,
    get scrollTop() {
      return pos
    },
    set scrollTop(y) {
      pos = Math.max(0, Math.min(y, this.scrollHeight - this.clientHeight))
    },
    addEventListener: (name, fn) => handlers.set(name, fn),
    removeEventListener: name => handlers.delete(name),
    ownerDocument: { getSelection: () => ({ isCollapsed: !selected }) },
    contains: () => true,
  }
  class Element {
    closest() {
      return true
    }
  }
  const observed = new Set()
  const { useTranscriptScroll } = renderModule(
    './useTranscriptScroll.ts',
    {
      react: {
        useCallback: fn => fn,
        useRef: initial => ({ current: initial ?? view }),
        useState: initial => [
          initial,
          value => {
            button = value
          },
        ],
        useLayoutEffect: effect => {
          dispose = effect()
        },
      },
      './aiOrganizePanelInteraction': interaction,
      './aiOrganizePanelModel': renderModule('./aiOrganizePanelModel.ts', {}),
    },
    {
      Element,
      ResizeObserver: class {
        constructor(fn) {
          resize = fn
        }
        observe(node) {
          observed.add(node)
        }
        disconnect() {
          observed.clear()
        }
      },
    }
  )
  const { scrollToBottom, followRef } = useTranscriptScroll('s', true)
  return {
    view,
    observed,
    handlers,
    resize,
    dispose,
    scrollToBottom,
    followRef,
    get button() {
      return button
    },
    set selected(value) {
      selected = value
    },
    clickDetails: () => handlers.get('click')({ target: new Element() }),
    scroll(top) {
      view.scrollTop = top
      handlers.get('scroll')()
    },
  }
}

test('transcript follows resize and streaming, pauses at earlier messages and resumes at the bottom', () => {
  const transcript = mountTranscript()
  const { view, observed, handlers, resize, dispose, scrollToBottom, followRef, scroll } =
    transcript
  assert.equal(observed.size, 2)
  assert.equal(view.scrollTop, 500)
  view.scrollHeight += 400
  resize()
  assert.equal(view.scrollTop, 900)
  scroll(0)
  view.scrollHeight += 50
  resize()
  assert.equal(view.scrollTop, 0)
  assert.equal(transcript.button, true)
  scroll(180)
  resize()
  assert.equal(view.scrollTop, 180)
  scroll(950)
  view.clientHeight = 250
  resize()
  assert.equal(view.scrollTop, 1000)
  transcript.clickDetails()
  view.scrollHeight += 500
  resize()
  assert.equal(view.scrollTop, 1000)
  assert.equal(followRef.current, false)
  scrollToBottom()
  assert.equal(view.scrollTop, 1500)
  assert.equal(transcript.button, false)
  transcript.selected = true
  view.scrollHeight += 120
  resize()
  assert.equal(view.scrollTop, 1500)
  transcript.selected = false
  scroll(0)
  view.scrollHeight = 250
  resize()
  view.scrollHeight = 700
  resize()
  assert.equal(view.scrollTop, 450)
  dispose()
  assert.equal(handlers.size, 0)
  assert.equal(observed.size, 0)
})

test('turn rail jumps to archived and recent user messages in the transcript, not the window', () => {
  const view = {
    scrollTo({ top }) {
      this.scrollTop = top
    },
    scrollBy({ top }) {
      this.scrollTop += top
    },
    scrollTop: 650,
    scrollHeight: 950,
    clientHeight: 300,
    getBoundingClientRect: () => ({ top: 52 }),
    querySelectorAll: () =>
      [16, 352, 811].map(top => ({
        getBoundingClientRect: () => ({ top: 52 + top - view.scrollTop }),
      })),
    addEventListener() {},
  }
  const { AiTurnRail } = renderModule(
    './AiTurnRail.tsx',
    {
      react: {
        memo: component => component,
        useMemo: read => read(),
        useRef: current => ({ current }),
        useState: initial => [initial, () => {}],
        useLayoutEffect: effect => effect(),
      },
      './agentContext': agentContext,
      './aiOrganizePanelInteraction': interaction,
    },
    {
      ResizeObserver: class {
        observe() {}
      },
    }
  )
  const pair = id => [
    { id, role: 'user', content: `prompt ${id}` },
    { id: `answer-${id}`, role: 'assistant', content: 'done' },
  ]
  const session = { archivedMessages: pair('a'), messages: [...pair('b'), ...pair('c')] }
  const followRef = { current: true }
  const tree = AiTurnRail({ session, transcript: { current: view }, followRef })
  const buttons = tree.props.children[0].props.children
  assert.equal(buttons.length, 3)
  assert.equal(buttons[2].props['aria-current'], 'location')
  buttons[0].props.onClick()
  assert.equal(view.scrollTop, 0)
  assert.equal(followRef.current, false)
  const wheel = tree.props.children[0].props.onWheel
  const currentTarget = { scrollTop: 0, clientHeight: 80, scrollHeight: 80 }
  wheel({ currentTarget, deltaY: 100, ctrlKey: true })
  assert.equal(view.scrollTop, 0)
  wheel({ currentTarget, deltaY: 100 })
  assert.equal(view.scrollTop, 100)
  wheel({ currentTarget: { ...currentTarget, scrollHeight: 150 }, deltaY: 100 })
  assert.equal(view.scrollTop, 100)
  buttons[1].props.onClick()
  assert.equal(view.scrollTop, 336)
  assert.equal(interaction.activeTurnIndex(view, view.querySelectorAll()), 1)
  buttons[2].props.onClick()
  assert.equal(view.scrollTop, 650)
  assert.equal(followRef.current, true)
})

test('live status reflects model and tool events without adding status messages to the transcript', () => {
  const { AiTaskStatus } = renderModule('./AiTaskStatus.tsx', {
    'lucide-react': require('lucide-react'),
    '../chat/TextShimmer': { TextShimmer: 'span' },
    '../chat/toolLabels': toolLabels,
    './aiOrganizePanelModel': { formatAiDuration: () => '4s' },
    '@/lib/i18n': { translate: (text, params) => text.replace('{action}', params?.action ?? '') },
  })
  let frame
  const stream = createAiReplyStream(next => {
    frame = next
  })
  const status = () =>
    renderToStaticMarkup(createElement(AiTaskStatus, { reply: frame, elapsedMs: 4000 }))
  stream.reset()
  assert.match(status(), /正在等待模型响应.*4s/)
  stream.push({ phase: 'reasoningToken', token: 'A' })
  assert.match(status(), /正在思考/)
  const tool = { toolCallId: '1', toolName: 'get_layout' }
  stream.push({ ...tool, phase: 'toolPending' })
  assert.match(status(), /正在准备工具调用/)
  stream.push({ ...tool, phase: 'toolCall', detail: '{}' })
  assert.match(status(), /正在执行：读取布局/)
  stream.push({ ...tool, phase: 'toolResult', detail: '{"ok":true}' })
  assert.match(status(), /正在分析结果：读取布局/)
  stream.push({ phase: 'compacting' })
  assert.match(status(), /正在压缩上下文/)
  stream.push({ phase: 'token', token: 'done' })
  assert.match(status(), /正在生成回复/)
  assert.equal(stream.answer(), 'done')
  assert.deepEqual(
    stream.finish().parts.map(p => p.type),
    ['reasoning', 'tool', 'text']
  )
})
