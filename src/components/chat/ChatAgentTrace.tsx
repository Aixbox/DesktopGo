import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { ChainOfThought } from './ChainOfThought'
import { ChatToolRecord } from './ChatTool'
import type { AiOrganizeMessage, AiReplyPart } from '@/lib/aiOrganizeSessions'
import { AiMarkdown } from '../ai/AiMarkdown'
import { formatAiDuration } from '../ai/aiOrganizePanelModel'
import { translate } from '@/lib/i18n'

interface ChatAgentTraceProps {
  message: AiOrganizeMessage
  liveParts?: AiReplyPart[]
  responseMs?: number
}

// Older sessions recorded the order of tools and reasoning only. Keep their
// original grouping instead of inferring text boundaries from punctuation.
function legacyTrace(message: AiOrganizeMessage) {
  const parts: AiReplyPart[] = []
  const segments = message.reasoningSegments ?? []
  const tools = message.toolCalls ?? []
  tools.forEach((record, index) => {
    const segment = segments.find((item, position) =>
      item.beforeToolId === undefined ? position === index : item.beforeToolId === record.id
    )
    if (segment) parts.push({ type: 'reasoning', text: segment.text })
    parts.push({ type: 'tool', record })
  })
  segments.forEach((segment, index) => {
    if (
      segment.beforeToolId === null ||
      (segment.beforeToolId === undefined && index >= tools.length)
    )
      parts.push({ type: 'reasoning', text: segment.text })
  })
  if (!segments.length && message.reasoning)
    parts.push({ type: 'reasoning', text: message.reasoning })
  return parts
}

function savedParts(message: AiOrganizeMessage): AiReplyPart[] {
  const parts = message.parts ?? legacyTrace(message)
  // A tool-only answer may have a local completion, interruption or error message.
  if (parts.some(part => part.type === 'text' && part.text.trim())) return parts
  return [...parts, { type: 'text', text: message.content }]
}

// Earlier text describes work in progress. Only the text after the final
// tool or reasoning block belongs outside the collapsible activity section.
function splitReply(parts: AiReplyPart[]) {
  let boundary = parts.length
  while (boundary && parts[boundary - 1].type === 'text') boundary--
  const answer = parts
    .slice(boundary)
    .map(part => (part.type === 'text' ? part.text : ''))
    .join('')
  return { steps: parts.slice(0, boundary), answer }
}

function ActivityStep({
  part,
  streaming,
  running,
}: {
  part: AiReplyPart
  streaming: boolean
  running: boolean
}) {
  if (part.type === 'tool') {
    return (
      <ChatToolRecord
        record={part.record}
        pending={running && part.record.state !== 'error' && !part.record.resultText}
      />
    )
  }
  if (!part.text.trim()) return null
  if (part.type === 'reasoning') return <ChainOfThought text={part.text} streaming={streaming} />
  return <AiMarkdown content={part.text} variant="progress" />
}

export function ChatAgentTrace({ message, liveParts, responseMs }: ChatAgentTraceProps) {
  const [expanded, setExpanded] = useState(true)
  const running = liveParts !== undefined
  const { steps, answer } = splitReply(liveParts ?? savedParts(message))
  const hasSteps = steps.length > 0
  const completed = !running && (!message.status || message.status === 'success')
  const time =
    responseMs === undefined ? null : (
      <span className="text-xs tabular-nums text-muted-foreground">
        {running
          ? `${translate('进行中')} · ${formatAiDuration(responseMs)}`
          : translate('用时 {time}', { time: formatAiDuration(responseMs) })}
      </span>
    )
  return (
    <div className="min-w-0 space-y-1.5">
      {hasSteps ? (
        <div>
          <button
            type="button"
            onClick={() => setExpanded(current => !current)}
            aria-expanded={expanded}
            className="-ml-1 flex min-h-6 items-center gap-2 rounded px-1 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDown
              aria-hidden="true"
              className={`size-3.5 shrink-0 motion-safe:transition-transform ${expanded ? '' : '-rotate-90'}`}
            />
            <span className="font-medium">{translate('执行过程')}</span>
            {time}
          </button>
          {expanded && (
            <div className="ml-[7px] mt-1 min-w-0 space-y-1.5 border-l border-border py-0.5 pl-3.5">
              {steps.map((part, index) => (
                <ActivityStep
                  key={part.type === 'tool' ? part.record.id : index}
                  part={part}
                  running={running}
                  streaming={running && !answer && index === steps.length - 1}
                />
              ))}
            </div>
          )}
        </div>
      ) : (
        time
      )}
      {answer.trim() && (
        <div className={hasSteps && expanded ? 'pt-2' : undefined}>
          {hasSteps && completed && expanded && (
            <div className="mb-2 flex items-center gap-2.5">
              <span className="accent-foreground text-xs font-medium">{translate('最终回复')}</span>
              <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
            </div>
          )}
          {message.status === 'failed' ? (
            <p className="whitespace-pre-wrap break-words text-sm leading-6 text-destructive">
              {answer}
            </p>
          ) : (
            <AiMarkdown content={running ? `${answer}▍` : answer} />
          )}
        </div>
      )}
    </div>
  )
}
