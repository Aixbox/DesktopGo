import {
  createAiOrganizeId,
  MAX_REASONING_TRACE_CHARS,
  type AiReplyPart,
  type AiToolCallRecord,
} from '../../lib/aiOrganizeSessions'
import type { AiAgentEvent } from './aiOrganizePanelModel'

export function emptyReply() {
  return {
    answer: '',
    active: 'waiting' as
      | 'waiting'
      | 'reasoning'
      | 'answer'
      | 'preparing'
      | 'tool'
      | 'review'
      | 'compacting',
    toolName: undefined as string | undefined,
    parts: [] as AiReplyPart[],
  }
}

type Reply = ReturnType<typeof emptyReply>

function appendDelta(reply: Reply, type: 'text' | 'reasoning', token: string) {
  const last = reply.parts[reply.parts.length - 1]
  const adjacent = last?.type === type
  const text = (adjacent ? last.text : '') + token
  const part = { type, text: type === 'reasoning' ? text.slice(-MAX_REASONING_TRACE_CHARS) : text }
  reply.parts = adjacent ? [...reply.parts.slice(0, -1), part] : [...reply.parts, part]
  reply.active = type === 'text' ? 'answer' : 'reasoning'
  if (type === 'text') reply.answer += token
}

function toolResult(record: AiToolCallRecord, resultText?: string): AiToolCallRecord {
  let state: AiToolCallRecord['state'] = 'success'
  try {
    if (resultText && JSON.parse(resultText)?.ok === false) state = 'error'
  } catch {
    // Tools can also return plain text.
  }
  return { ...record, resultText, state }
}

// Reserve a position at the first tool delta. Execution and results update that
// position, even if another tool or an explanation has already appeared.
function updateTool(reply: Reply, event: AiAgentEvent) {
  const { phase, toolCallId, toolName, detail } = event
  const pending = reply.parts.findIndex(part => {
    if (part.type !== 'tool' || part.record.resultText !== undefined) return false
    if (toolCallId && part.record.callId) return part.record.callId === toolCallId
    if (phase === 'toolPending' || (part.record.name && part.record.name !== toolName)) return false
    return phase === 'toolResult' || part.record.argsText === undefined
  })
  const part = reply.parts[pending]
  if (part?.type === 'tool') {
    const record =
      phase === 'toolResult'
        ? toolResult(part.record, detail)
        : {
            ...part.record,
            name: toolName || part.record.name,
            callId: toolCallId || part.record.callId,
            argsText: detail,
          }
    reply.parts = reply.parts.map((item, i) => (i === pending ? { type: 'tool', record } : item))
    return true
  }
  if (phase === 'toolResult') return false
  const record: AiToolCallRecord = {
    id: createAiOrganizeId('ai-tool'),
    callId: toolCallId,
    name: toolName ?? '',
    argsText: detail,
    state: 'success',
  }
  reply.parts = [...reply.parts, { type: 'tool', record }]
  return true
}

// Publish phase changes immediately; only batch adjacent text deltas.
export function createAiReplyStream(publish: (reply: Reply) => void) {
  let reply = emptyReply()
  let timer: ReturnType<typeof setTimeout> | undefined
  function flush() {
    clearTimeout(timer)
    timer = undefined
    publish({ ...reply })
  }
  function snapshot() {
    return { parts: reply.parts.length ? reply.parts : undefined }
  }
  return {
    reset() {
      reply = emptyReply()
      flush()
    },
    push(event: AiAgentEvent) {
      const { phase, token } = event
      if (phase === 'compacting' || (phase === 'model' && reply.active === 'compacting')) {
        reply.active = phase === 'compacting' ? 'compacting' : 'waiting'
        flush()
        return
      }
      if (phase === 'toolPending' || phase === 'toolCall' || phase === 'toolResult') {
        if (!updateTool(reply, event)) return
        if (phase !== 'toolResult') {
          reply.active = phase === 'toolPending' ? 'preparing' : 'tool'
          reply.toolName = event.toolName
        } else if (reply.active === 'tool' || reply.active === 'preparing') {
          const pending = reply.parts.find(
            part => part.type === 'tool' && part.record.resultText === undefined
          )
          reply.toolName = pending?.type === 'tool' ? pending.record.name : event.toolName
          reply.active =
            pending?.type === 'tool' ? (pending.record.argsText ? 'tool' : 'preparing') : 'review'
        }
        flush()
        return
      }
      if (!token || (phase !== 'token' && phase !== 'reasoningToken')) return
      const previous = reply.active
      appendDelta(reply, phase === 'token' ? 'text' : 'reasoning', token)
      if (previous !== reply.active) flush()
      else timer ??= setTimeout(flush, 32)
    },
    answer: () => reply.answer.trim(),
    snapshot,
    finish() {
      clearTimeout(timer)
      timer = undefined
      return snapshot()
    },
  }
}
