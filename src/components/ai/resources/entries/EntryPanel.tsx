import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CapabilityCall, OperationContext, Result } from '../../contracts'
import {
  entryInfo,
  entryKinds,
  entryMessages,
  libraryTarget,
  type EntryKind,
  type EntryLocale,
} from './catalog'
import type { EntryManager } from './manager'
import { runEntryBatch, type EntryConfirmation } from './review'

const field = 'rounded-lg border border-current/20 bg-transparent px-3 py-2'
export function EntryApproval({
  controller,
  locale,
}: {
  controller: EntryConfirmation
  locale: EntryLocale
}) {
  const review = useSyncExternalStore(controller.subscribe, controller.read, () => null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (review && el) {
      el.showModal()
      return () => el.close()
    }
  }, [review])
  if (!review) return null
  const m = entryMessages[locale],
    info = entryInfo(review.kind)
  const show = (value: string) =>
    value.replace(/[\p{Cc}\p{Cf}]/gu, c => `\\u${c.codePointAt(0)?.toString(16).padStart(4, '0')}`)
  return (
    <dialog
      ref={dialog}
      className="m-auto max-h-[80vh] w-[32rem] max-w-[90vw] space-y-3 overflow-auto rounded-2xl bg-white p-5 text-sm text-neutral-900 shadow-xl backdrop:bg-black/40 dark:bg-neutral-900 dark:text-white"
      onCancel={e => controller.decide(review, false, e.nativeEvent)}
    >
      <h3 className="font-semibold">
        {info.risk} · {review.undo ? m.undo + ' · ' : ''}
        {info.aliases[locale === 'zh' ? 0 : 1]}
      </h3>
      <p>{m.review}</p>
      <p className="break-all text-xs opacity-70">
        {show(review.caller)} · {review.planId} v{review.revision} · {show(review.target)}
      </p>
      <pre dir="ltr" className="whitespace-pre-wrap break-all rounded-lg bg-neutral-500/10 p-3">
        {show(review.before) || '—'}
        {'\n→ '}
        {show(review.after) || '—'}
      </pre>
      {(review.kind === 'arguments' || review.kind === 'directory') && <p>{m.launch}</p>}
      <p>{m.effects}</p>
      {!info.recoverable && <p className="text-red-500">{m.irreversible}</p>}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          className={field}
          onClick={e => controller.decide(review, false, e.nativeEvent)}
        >
          {m.keep}
        </button>
        <button
          type="button"
          className="rounded-lg bg-blue-600 px-3 py-2 text-white"
          onClick={e => controller.decide(review, true, e.nativeEvent)}
        >
          {review.undo ? m.undo : m.apply}
        </button>
      </div>
    </dialog>
  )
}

interface Props {
  manager: EntryManager
  locale: EntryLocale
  context: OperationContext
  items: readonly { id: string; name: string }[]
  /** Local host grants the displayed selection IDs, dispatches the preview and awaits W02 approval/result. */
  run: (call: CapabilityCall, signal: AbortSignal) => Promise<Result<unknown>>
}
export function EntryPanel({ manager, locale, context, items, run }: Props) {
  const offered = entryKinds.filter(k => context.scope.operations.includes(entryInfo(k, true).id))
  const [kind, setKind] = useState<EntryKind>(() => offered[0] ?? 'import')
  const [target, setTarget] = useState('')
  const [value, setValue] = useState('')
  const [url, setUrl] = useState('')
  const [files, setFiles] = useState<Awaited<ReturnType<EntryManager['pick']>>>([])
  const [status, setStatus] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => () => files.forEach(f => manager.discard(f.handle)), [files, manager])
  const m = entryMessages[locale]
  const creating = kind === 'import' || kind === 'websiteAdd'
  const targetId = creating ? libraryTarget : target
  const picking = kind === 'directory' || kind === 'import' || kind === 'artwork'
  function reset() {
    setFiles([])
    setStatus([])
    setValue('')
    setUrl('')
  }
  async function submit() {
    const c = new AbortController()
    controller.current = c
    setBusy(true)
    try {
      const args = picking
        ? files.map(({ handle, targetId }) => ({ handle, targetId }))
        : kind === 'arguments'
          ? [manager.launchInput(context, targetId, value)]
          : [
              {
                targetId,
                ...(kind === 'websiteAdd' || kind === 'websiteEdit' ? { url } : {}),
                ...(['websiteAdd', 'rename', 'icon'].includes(kind) ? { value } : {}),
              },
            ]
      const result = await runEntryBatch(
        args.map(input => ({ id: entryInfo(kind, true).id, version: 1, args: input })),
        run,
        c.signal
      )
      setStatus(
        result.map(
          (item, i) =>
            `${files[i]?.label ?? entryInfo(kind).aliases[locale === 'zh' ? 0 : 1]} · ${item.ok ? '✓' : item.reason === 'partial' || item.reason === 'timeout' ? m.manual : `${m.failed} (${item.reason})`}`
        )
      )
      setFiles([])
      setValue('')
    } catch {
      setStatus([m.failed])
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="space-y-3 rounded-xl border border-current/10 p-4 text-sm">
      <h3 className="font-medium">{m.title}</h3>
      <p className="text-xs opacity-75">{m.effects}</p>
      <fieldset disabled={busy} className="grid gap-2">
        <select
          className={field}
          aria-label={m.title}
          value={kind}
          onChange={e => {
            reset()
            setKind(e.target.value as EntryKind)
          }}
        >
          {offered.map(k => (
            <option key={k} value={k}>
              {entryInfo(k).aliases[locale === 'zh' ? 0 : 1]}
            </option>
          ))}
        </select>
        {!creating && (
          <select
            className={field}
            aria-label={m.choose}
            value={target}
            onChange={e => {
              reset()
              setTarget(e.target.value)
            }}
          >
            <option value="">{m.choose}</option>
            {items.map(i => (
              <option key={i.id} value={i.id}>
                {i.name} · {i.id}
              </option>
            ))}
          </select>
        )}
        {picking && (
          <button
            className={field}
            type="button"
            disabled={!targetId}
            onClick={async e => {
              if (!e.isTrusted) return
              setBusy(true)
              try {
                setFiles(await manager.pick(context, targetId, kind === 'artwork'))
              } catch {
                setStatus([m.failed])
              } finally {
                setBusy(false)
              }
            }}
          >
            {kind === 'directory' ? m.folder : m.pick}
          </button>
        )}
        {files.map(f => (
          <div key={f.handle} className="break-all">
            {f.label}
          </div>
        ))}
        {(kind === 'websiteAdd' || kind === 'websiteEdit') && (
          <input
            className={field}
            aria-label={m.url}
            placeholder={m.url}
            value={url}
            onChange={e => setUrl(e.target.value)}
          />
        )}
        {['arguments', 'websiteAdd', 'rename', 'icon'].includes(kind) && (
          <label className="grid gap-1">
            {kind === 'arguments' ? m.args : kind === 'icon' ? m.text : m.name}
            <input
              className={field}
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={e => setValue(e.target.value)}
            />
          </label>
        )}
        {(kind === 'arguments' || kind === 'directory') && <p>{m.launch}</p>}
        <button
          className={field}
          type="button"
          disabled={!targetId || (picking && !files.length)}
          onClick={e => {
            if (e.isTrusted) void submit()
          }}
        >
          {m.plan}
        </button>
      </fieldset>
      <button
        type="button"
        onClick={() => {
          controller.current?.abort()
          reset()
        }}
      >
        {busy ? m.keep : m.cancel}
      </button>
      <div role="status">
        {status.map((s, i) => (
          <p key={i}>{s}</p>
        ))}
      </div>
    </section>
  )
}
