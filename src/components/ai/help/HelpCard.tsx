import type { AppLanguage } from '@/types'
import type { diagnoseHelp } from './diagnosis'
import type { searchLocalHelp } from './knowledge'

import { helpMessages } from './messages'

type Diagnosis = Awaited<ReturnType<typeof diagnoseHelp>>
type Results = ReturnType<typeof searchLocalHelp>
type HelpProps = {
  language: AppLanguage
  onLocate?: (destination: NonNullable<Diagnosis['settings']>) => void
  onPage?: (page: number) => void
} & ({ diagnosis: Diagnosis; results?: never } | { diagnosis?: never; results: Results })

/** Local presentation only: never render knowledge as Markdown, links, HTML or tool calls. */
export function HelpCard({ language, diagnosis, results, onLocate, onPage }: HelpProps) {
  const label = helpMessages[language]
  const evidence = diagnosis?.evidence ?? results
  const destination = diagnosis?.settings
  return (
    <section className="space-y-3 rounded-xl border bg-card p-3 text-sm text-card-foreground">
      {diagnosis && (
        <>
          <h3 className="font-medium">
            {label[diagnosis.topic]} · {diagnosis.version ?? '—'}
          </h3>
          {(['facts', 'unknown', 'hypotheses', 'suggestions'] as const).map(
            group =>
              diagnosis[group].length > 0 && (
                <div key={group}>
                  <h4 className="font-medium">{label[group]}</h4>
                  <ul className="list-disc pl-5">
                    {diagnosis[group].map(value => (
                      <li key={value}>{value}</li>
                    ))}
                  </ul>
                </div>
              )
          )}
          {destination && onLocate && (
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => onLocate(destination)}
            >
              {label.settings} · {label[diagnosis.topic]}
            </button>
          )}
        </>
      )}
      {evidence && (
        <>
          {evidence.historical && <p>{label.historical}</p>}
          {evidence.status !== 'matched' && (
            <p role="status">
              {evidence.version} · {label[evidence.status]}
            </p>
          )}
          {evidence.citations.map(
            ({ source, document, language: lang, line, version, heading, excerpt }, index) => (
              <blockquote key={index} className="break-words border-l-2 pl-3">
                <div className="text-xs text-muted-foreground">
                  {label[source]} · {version} · {lang} ·{' '}
                  <bdi>
                    {document}:{line} {heading}
                  </bdi>
                </div>
                <bdi>{excerpt}</bdi>
              </blockquote>
            )
          )}
          {onPage && evidence.nextPage !== null && (
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => onPage(evidence.nextPage!)}
            >
              {label.next}
            </button>
          )}
        </>
      )}
    </section>
  )
}
