import { useState } from 'react'
import { Brain, ChevronDown, Loader2 } from 'lucide-react'
import { translate } from '@/lib/i18n'
import { AiMarkdown } from '../ai/AiMarkdown'
import { TextShimmer } from './TextShimmer'

interface ChainOfThoughtProps {
  text: string
  streaming?: boolean
  defaultOpen?: boolean
}

// Some providers send only a sequence of bold summary headings. Preserve the
// provider's wording and distinguish those headings from a detailed summary.
function summaryHeadings(text: string, streaming: boolean) {
  const lines = text
    .trim()
    .split(/\n+/)
    .map(line => line.trim())
    .filter(Boolean)
  const headings: string[] = []
  for (const [index, line] of lines.entries()) {
    const match = /^\*\*([^*]+)\*\*$/.exec(line)
    if (match) headings.push(match[1])
    // Keep the disclosure steady while the next heading is arriving in chunks.
    else if (
      streaming &&
      index === lines.length - 1 &&
      (line === '*' || /^\*\*[^*]*\*?$/.test(line))
    ) {
      const partial = line.slice(2).replace(/\*$/, '').trim()
      if (partial) headings.push(partial)
    } else return undefined
  }
  return headings
}

export function ChainOfThought({
  text,
  streaming = false,
  defaultOpen = false,
}: ChainOfThoughtProps) {
  const [expanded, setExpanded] = useState<boolean>()
  if (!text.trim()) return null
  const headings = summaryHeadings(text, streaming)
  const open = expanded ?? (defaultOpen || (streaming && !headings))
  const Icon = streaming ? Loader2 : Brain
  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setExpanded(!open)}
        aria-expanded={open}
        className="-ml-1 flex min-h-6 items-center gap-1.5 rounded px-1 text-xs leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon
          aria-hidden="true"
          className={streaming ? 'accent-foreground size-3.5 motion-safe:animate-spin' : 'size-3.5'}
        />
        {streaming ? <TextShimmer>{translate('思考中')}</TextShimmer> : translate('思考摘要')}
        {headings && headings.length > 0 && (
          <span>{translate('{count} 个要点', { count: headings.length })}</span>
        )}
        <ChevronDown aria-hidden="true" className={open ? 'size-3' : 'size-3 -rotate-90'} />
      </button>
      {open && (
        <div className="ml-5 mt-1 min-w-0 text-[13px] leading-5 text-muted-foreground">
          {headings ? (
            <ul className="list-disc space-y-1 break-words pl-4">
              {headings.map((heading, index) => (
                <li key={index}>{heading}</li>
              ))}
            </ul>
          ) : (
            <AiMarkdown content={text} variant="progress" />
          )}
        </div>
      )}
    </div>
  )
}
