import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { translate } from '@/lib/i18n'
import type { AiOrganizeMessage, AiOrganizeSession } from '../../lib/aiOrganizeSessions'
import { ChatMessageAssistant, ChatMessageUser } from '../chat/ChatMessage'
import { AiMarkdown } from './AiMarkdown'
import { conversationTurns } from './agentContext'
import { activeTurnIndex, nextMarker, turnScrollTop } from './aiOrganizePanelInteraction'

// Plain archived turns have no runnable checkpoint. Keep the original text
// selectable and avoid parsing old Markdown again on each streaming delta.
export const ArchivedTurns = memo(function ArchivedTurns({
  messages,
}: {
  messages: AiOrganizeMessage[]
}) {
  return messages.map(message =>
    message.role === 'user' ? (
      <ChatMessageUser key={message.id} turnId={message.id}>
        <p className="whitespace-pre-wrap break-words">{message.content}</p>
      </ChatMessageUser>
    ) : (
      <ChatMessageAssistant key={message.id}>
        <AiMarkdown content={message.content} />
        {message.error && (
          <p className="mt-1 break-words text-xs text-destructive">{message.error}</p>
        )}
      </ChatMessageAssistant>
    )
  )
})

interface TurnRailProps {
  session: AiOrganizeSession
  transcript: RefObject<HTMLDivElement | null>
  followRef: RefObject<boolean>
}

function useCurrentTurn(
  transcript: TurnRailProps['transcript'],
  followRef: TurnRailProps['followRef'],
  count: number
) {
  const [active, setActive] = useState(count - 1)
  const anchors = useRef<HTMLElement[]>([])
  const target = useRef<number | null>(null)
  useLayoutEffect(() => {
    const view = transcript.current
    if (!view || !count) return
    anchors.current = Array.from(view.querySelectorAll<HTMLElement>('[data-ai-turn]'))
    target.current = null
    const update = () => {
      const selected = target.current
      if (
        selected !== null &&
        Math.abs(turnScrollTop(view, anchors.current[selected]) - view.scrollTop) <= 1
      )
        return
      target.current = null
      setActive(activeTurnIndex(view, anchors.current))
    }
    const observer = new ResizeObserver(update)
    observer.observe(view)
    if (view.firstElementChild) observer.observe(view.firstElementChild)
    view.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      view.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [transcript, count])
  const jump = (index: number) => {
    const view = transcript.current
    const anchor = anchors.current[index]
    if (!view || !anchor) return
    const top = turnScrollTop(view, anchor)
    followRef.current = index === count - 1 && top >= view.scrollHeight - view.clientHeight - 1
    target.current = index
    setActive(index)
    view.scrollTo({ top, behavior: 'auto' })
  }
  return { active, jump }
}

export const AiTurnRail = memo(function AiTurnRail({
  session,
  transcript,
  followRef,
}: TurnRailProps) {
  const turns = useMemo(() => conversationTurns(session), [session])
  const { active, jump } = useCurrentTurn(transcript, followRef, turns.length)
  const rail = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState<{ index: number; y: number }>()
  useLayoutEffect(() => {
    const list = rail.current
    const marker = list?.children[active] as HTMLElement | undefined
    if (!list || !marker) return
    const top = marker.offsetTop
    if (top < list.scrollTop) list.scrollTop = top
    else if (top + marker.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = top + marker.offsetHeight - list.clientHeight
  }, [active, turns.length])

  const show = (index: number, marker: HTMLElement) => {
    const y =
      marker.offsetTop +
      (rail.current?.offsetTop ?? 0) -
      (rail.current?.scrollTop ?? 0) +
      marker.offsetHeight / 2
    setPreview({ index, y })
  }
  if (!turns.length) return null
  return (
    <nav
      aria-label={translate('对话轮次')}
      className="pointer-events-none absolute inset-y-4 right-3 flex w-6 flex-col justify-center"
    >
      <div
        ref={rail}
        className="pointer-events-auto relative min-h-0 overflow-y-auto [scrollbar-width:none]"
        onWheel={event => {
          const list = event.currentTarget
          if (event.ctrlKey || !event.deltaY || !transcript.current) return
          const atEdge =
            event.deltaY < 0
              ? list.scrollTop <= 0
              : list.scrollTop + list.clientHeight >= list.scrollHeight - 1
          if (!atEdge) return
          const unit =
            event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? transcript.current.clientHeight : 1
          transcript.current.scrollBy({ top: event.deltaY * unit })
        }}
        onScroll={() => setPreview(undefined)}
        onMouseLeave={() => setPreview(undefined)}
      >
        {turns.map((turn, index) => (
          <button
            key={turn.id}
            type="button"
            aria-current={active === index ? 'location' : undefined}
            aria-label={translate('第 {turn} 轮：{prompt}', {
              turn: index + 1,
              prompt: turn.content.slice(0, 100),
            })}
            tabIndex={active === index ? 0 : -1}
            onKeyDown={event => {
              const next = nextMarker(event.key, index, turns.length)
              if (next === undefined) return
              event.preventDefault()
              rail.current?.querySelectorAll('button')[next]?.focus()
            }}
            onMouseEnter={event => show(index, event.currentTarget)}
            onFocus={event => show(index, event.currentTarget)}
            onBlur={() => setPreview(undefined)}
            onClick={() => jump(index)}
            className="group/turn flex h-6 w-full items-center justify-end rounded-sm pr-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span
              aria-hidden="true"
              className={`h-0.5 w-4 origin-right rounded-full motion-safe:transition-[transform,background-color] group-hover/turn:scale-x-100 group-focus-visible/turn:scale-x-100 ${active === index ? 'accent-foreground bg-current' : 'scale-x-50 bg-muted-foreground/45 group-hover/turn:bg-foreground/75'}`}
            />
          </button>
        ))}
      </div>
      {preview && turns[preview.index] && (
        <div
          aria-hidden="true"
          style={{ top: preview.y }}
          className="pointer-events-none absolute right-full z-10 flex w-max max-w-[min(17rem,65vw)] -translate-y-1/2 items-center gap-2 rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-sm"
        >
          <span className="tabular-nums text-muted-foreground">{preview.index + 1}</span>
          <span className="truncate">{turns[preview.index].content.slice(0, 100)}</span>
        </div>
      )}
    </nav>
  )
})
