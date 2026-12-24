import type {
  Api,
  AssistantMessage,
  Message,
  Model,
  TextContent,
  ToolCall,
} from '@earendil-works/pi-ai'
import type { AiOrganizeMessage } from './aiOrganizeSessions'
import { aiConnectionOrigin } from './aiModelProfile'

interface AssistantContext {
  role: 'assistant'
  content: (TextContent | ToolCall)[]
  deepSeekReasoning?: { origin: string; model: string; text: string }
}

export type AiContextMessage =
  | AssistantContext
  | {
      role: 'toolResult'
      toolCallId: string
      toolName: string
      content: TextContent[]
      isError: boolean
    }

function readAssistant(blocks: unknown[], pending: Map<string, string>) {
  const content: (TextContent | ToolCall)[] = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || !('type' in block)) return
    if (block.type === 'thinking') continue
    if (block.type === 'text' && 'text' in block && typeof block.text === 'string') {
      content.push({ type: 'text', text: block.text })
      continue
    }
    if (block.type !== 'toolCall') return
    const { id, name, arguments: args } = block as ToolCall
    if (typeof id !== 'string' || !id || pending.has(id) || typeof name !== 'string' || !name)
      return
    if (!args || typeof args !== 'object' || Array.isArray(args)) return
    pending.set(id, name)
    content.push({ type: 'toolCall', id, name, arguments: args })
  }
  return content
}

function readReasoning(value: unknown): AssistantContext['deepSeekReasoning'] {
  if (!value || typeof value !== 'object') return
  const { origin, model, text } = value as Record<string, unknown>
  if (typeof origin !== 'string' || aiConnectionOrigin(origin) !== origin) return
  if (typeof model === 'string' && typeof text === 'string') return { origin, model, text }
}

// Apply the same whitelist to Pi messages and saved JSON. In particular, tool
// details, transport metadata and signatures are not part of the saved payload.
export function normalizeTurnContext(value: unknown): AiContextMessage[] | undefined {
  if (!Array.isArray(value)) return
  const messages: AiContextMessage[] = []
  const pending = new Map<string, string>()
  for (const message of value) {
    if (!Array.isArray(message?.content)) return
    if (message.role === 'assistant') {
      if (pending.size) return
      const content = readAssistant(message.content, pending)
      if (!content?.length) return
      const assistant: AssistantContext = { role: 'assistant', content }
      const replay = readReasoning(message.deepSeekReasoning)
      if (replay) assistant.deepSeekReasoning = replay
      messages.push(assistant)
      continue
    }
    const { toolCallId, toolName, isError } = message
    if (
      message.role !== 'toolResult' ||
      !pending.has(toolCallId) ||
      pending.get(toolCallId) !== toolName
    )
      return
    pending.delete(toolCallId)
    const content: TextContent[] = []
    for (const block of message.content) {
      if (block?.type !== 'text' || typeof block.text !== 'string') return
      content.push({ type: 'text', text: block.text })
    }
    messages.push({ role: 'toolResult', toolCallId, toolName, content, isError: isError === true })
  }
  if (!pending.size && (!messages.length || messages[messages.length - 1].role === 'assistant'))
    return messages
}

export function captureTurnContext(messages: Message[], model?: Model<Api>) {
  let start = messages.length - 1
  while (start >= 0 && messages[start].role !== 'user') start--
  const turn = messages.slice(start + 1)
  const origin = model?.provider === 'deepseek' && aiConnectionOrigin(model.baseUrl)
  if (!origin && !turn.some(message => message.role === 'toolResult')) return
  const saved = normalizeTurnContext(turn)
  if (!origin || !saved) return saved
  // With tools declared, DeepSeek requires reasoning_content even on the final
  // answer. Display traces can be truncated, so retain the original field here.
  for (const [index, item] of saved.entries()) {
    const message = turn[index]
    if (item.role !== 'assistant' || message.role !== 'assistant') continue
    const text = message.content
      .flatMap(block =>
        block.type === 'thinking' && block.thinkingSignature === 'reasoning_content'
          ? [block.thinking]
          : []
      )
      .join('\n')
    if (text) item.deepSeekReasoning = { origin, model: message.model, text }
  }
  if (saved.some(item => item.role === 'toolResult' || item.deepSeekReasoning)) return saved
}

export function replayAssistantContent(
  message: AssistantContext,
  model: Model<Api>
): AssistantMessage['content'] {
  const replay = message.deepSeekReasoning
  if (
    !replay ||
    model.provider !== 'deepseek' ||
    replay.model !== model.id ||
    replay.origin !== aiConnectionOrigin(model.baseUrl)
  )
    return message.content
  return [
    { type: 'thinking', thinking: replay.text, thinkingSignature: 'reasoning_content' },
    ...message.content,
  ]
}

/** Older sessions only have display records. Replay the pairs that survived. */
export function turnContext(message: AiOrganizeMessage): AiContextMessage[] | undefined {
  if (message.contextMessages !== undefined) return message.contextMessages
  const records = message.parts?.flatMap(part => (part.type === 'tool' ? [part.record] : []))
  const history: AiContextMessage[] = []
  for (const record of records?.length ? records : (message.toolCalls ?? [])) {
    if (!record.argsText || !record.resultText) continue
    const id = record.id
    const name = record.name
    try {
      const args = JSON.parse(record.argsText)
      if (!args || typeof args !== 'object' || Array.isArray(args)) continue
      history.push(
        { role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: args }] },
        {
          role: 'toolResult',
          toolCallId: id,
          toolName: name,
          isError: record.state === 'error',
          content: [{ type: 'text', text: record.resultText }],
        }
      )
    } catch {
      // Older card arguments could be truncated in the middle of a JSON object.
      continue
    }
  }
  if (!history.length) return
  history.push({ role: 'assistant', content: [{ type: 'text', text: message.content }] })
  return history
}
