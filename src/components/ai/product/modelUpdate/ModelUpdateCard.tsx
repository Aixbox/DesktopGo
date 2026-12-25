import { useState } from 'react'
import type { AppLanguage } from '../../../../types'
import { modelUpdateMessages } from './messages'
import {
  modelUpdateCapabilities,
  type ModelPage,
  type ModelUpdateChange,
  type UpdateStatus,
} from './service'

type Action = 'switch' | 'install'
export interface ModelUpdateCardProps {
  language: AppLanguage
  update?: UpdateStatus
  models?: ModelPage
  busy?: boolean
  outcome?: 'failed' | 'restored' | 'manual' | 'applied' | 'restart-required' | 'conflict'
  onCheck: () => void
  onPage: (offset: number) => void
  onSettings: (tab: 'ai' | 'update') => void
  /** Trusted UI only. Verify preview and issue single-use approval; L4 requires native confirmation. */
  onConfirm: (call: { id: string; version: 1; args: ModelUpdateChange }) => void
  onCancel: (snapshot: string) => void
}
const button = 'text-primary hover:underline disabled:opacity-50'

/** Pass only host-returned status/pages, never assistant-generated content. */
export function ModelUpdateCard({
  language,
  update,
  models,
  busy,
  outcome,
  onCheck,
  onPage,
  onSettings,
  onConfirm,
  onCancel,
}: ModelUpdateCardProps) {
  const t = modelUpdateMessages[language]
  const [pending, setPending] = useState<{ kind: Action; args: ModelUpdateChange } | null>(null)
  const release = update?.release
  const review =
    pending &&
    (pending.kind === 'install'
      ? release?.snapshot === pending.args.snapshot && release.version === pending.args.target
      : models?.snapshot === pending.args.snapshot &&
        models.options.some(o => o.id === pending.args.target))
      ? pending
      : null
  const disabled = busy || !!review
  function details(option: ModelPage['options'][number]) {
    const source =
      option.source === 'manual'
        ? t.manualLimit
        : option.source === 'catalog'
          ? t.catalog
          : option.source === 'provider'
            ? t.provider
            : t.estimate
    return (
      <div>
        <bdi className="font-medium">{option.id}</bdi>
        <p className="text-xs text-muted-foreground">
          {t.context}: {option.contextWindow} ({source}) · {t.output}: {option.outputLimit} ·{' '}
          {t.reasoning}: {option.reasoning === null ? t.unknown : option.reasoning ? t.yes : t.no} ·{' '}
          {t.effort}: {option.effort}
        </p>
      </div>
    )
  }
  return (
    <section
      className="space-y-3 rounded-xl border bg-card p-3 text-sm text-card-foreground"
      aria-busy={busy}
    >
      {update && (
        <div className="space-y-2">
          <h3 className="font-medium">
            {t.version}: {update.current}
          </h3>
          {!update.configured ? (
            <p>{t.unavailable}</p>
          ) : (
            <>
              {release ? (
                <>
                  <h4>
                    {t.notes} · {release.version}
                  </h4>
                  <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words">
                    <bdi>{release.notes || t.empty}</bdi>
                  </p>
                  <button
                    type="button"
                    className={button}
                    disabled={disabled}
                    onClick={() =>
                      setPending({
                        kind: 'install',
                        args: { snapshot: release.snapshot, target: release.version },
                      })
                    }
                  >
                    {t.install}
                  </button>
                </>
              ) : (
                update.checked && <p>{t.latest}</p>
              )}
              <div>
                <button type="button" className={button} disabled={disabled} onClick={onCheck}>
                  {t.check}
                </button>
              </div>
            </>
          )}
          <button
            type="button"
            className={button}
            disabled={disabled}
            onClick={() => onSettings('update')}
          >
            {t.update}
          </button>
        </div>
      )}
      {models && (
        <div className="space-y-2">
          {models.current && (
            <>
              <h3>{t.current}</h3>
              {details(models.current)}
            </>
          )}
          <h4>{t.models}</h4>
          {!models.options.length && <p>{t.none}</p>}
          {models.options.map(option => (
            <div className="flex items-center justify-between gap-2 break-all" key={option.id}>
              {details(option)}
              <button
                type="button"
                className={`${button} shrink-0`}
                disabled={disabled || !models.snapshot}
                onClick={() =>
                  models.snapshot &&
                  setPending({
                    kind: 'switch',
                    args: { snapshot: models.snapshot, target: option.id },
                  })
                }
              >
                {t.switch}
              </button>
            </div>
          ))}
          <div className="flex gap-3">
            <button type="button" className={button} disabled={disabled} onClick={() => onPage(0)}>
              {t.first}
            </button>
            {models.next !== null && (
              <button
                type="button"
                className={button}
                disabled={disabled}
                onClick={() => onPage(models.next!)}
              >
                {t.next}
              </button>
            )}
          </div>
          <button
            type="button"
            className={button}
            disabled={disabled}
            onClick={() => onSettings('ai')}
          >
            {t.ai}
          </button>
        </div>
      )}
      {review && (
        <div role="group" className="space-y-2 rounded-lg border p-2">
          <p>
            {t[review.kind]}: {review.kind === 'install' ? release?.current : models?.current?.id} →{' '}
            {review.args.target}
          </p>
          <p>{review.kind === 'install' ? t.restart : t.future}</p>
          <div className="flex gap-4">
            <button
              type="button"
              disabled={busy}
              className={button}
              onClick={() => {
                setPending(null)
                onCancel(review.args.snapshot)
              }}
            >
              {t.cancel}
            </button>
            <button
              type="button"
              disabled={busy}
              className={button}
              onClick={event => {
                if (!event.nativeEvent.isTrusted) return
                setPending(null)
                onConfirm({
                  id: modelUpdateCapabilities[review.kind].id,
                  version: 1,
                  args: review.args,
                })
              }}
            >
              {t.confirm} · {t[review.kind]}
            </button>
          </div>
        </div>
      )}
      {outcome && <p role="status">{t[outcome]}</p>}
    </section>
  )
}
