import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Brain, ChevronDown, Loader2 } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { TextShimmer } from './TextShimmer'
import { isNearScrollBottom } from '@/components/ai/aiOrganizePanelModel'
import { hasTranscriptSelection } from '@/components/ai/aiOrganizePanelInteraction'

interface ChainOfThoughtProps {
  /** 模型输出的推理正文（流式或已持久化）。 */
  text: string
  /** true = 推理仍在流式输出；结束时自动折叠。 */
  streaming?: boolean
  /** 外层总耗时展开时，已完成的思考段默认展开。 */
  defaultOpen?: boolean
}

/**
 * 深度思考折叠块（DeepSeek / Ant Design X 风格）：流式时默认展开、
 * 触发器微光显示「思考中」，正文是模型输出的推理文本，结束自动折叠，
 * 点击可回看。不展示应用内部的流水线状态。
 */
export function ChainOfThought({
  text,
  streaming = false,
  defaultOpen = false,
}: ChainOfThoughtProps) {
  const contentRef = useRef<HTMLDivElement | null>(null)
  const prefersReducedMotion = useReducedMotion()
  const [open, setOpen] = useState(streaming || defaultOpen)
  const [wasStreaming, setWasStreaming] = useState(streaming)

  // 思考结束（streaming 翻转）时自动折叠，只展示最终回复。
  if (wasStreaming !== streaming) {
    setWasStreaming(streaming)
    if (!streaming) setOpen(false)
  }

  useEffect(() => {
    if (!open || !streaming) return
    const content = contentRef.current
    if (!content || hasTranscriptSelection(content) || !isNearScrollBottom(content, 24)) return
    content.scrollTop = content.scrollHeight
  }, [open, streaming, text])

  if (!text.trim()) return null

  const triggerLabel = streaming ? (
    <TextShimmer>{translate('思考中')}</TextShimmer>
  ) : (
    translate('思考过程')
  )

  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen(current => !current)}
        aria-expanded={open}
        className="-ml-1 flex min-h-6 items-center gap-1.5 rounded px-1 text-xs leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {streaming ? (
          <Loader2
            aria-hidden="true"
            className="accent-foreground size-3.5 shrink-0 motion-safe:animate-spin"
          />
        ) : (
          <Brain aria-hidden="true" className="size-3.5 shrink-0" />
        )}
        {triggerLabel}
        <ChevronDown
          aria-hidden="true"
          className={`size-3 motion-safe:transition-transform ${open ? '' : '-rotate-90'}`}
        />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="chain-of-thought-content"
            initial={prefersReducedMotion ? false : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={prefersReducedMotion ? undefined : { height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div ref={contentRef} className="ml-5 mt-1 max-h-44 overflow-y-auto pr-1">
              <p className="whitespace-pre-wrap break-words text-[13px] leading-5 text-muted-foreground">
                {text}
              </p>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
