import { useEffect, useState } from 'react'
import { getCurrentLanguage } from '../../../lib/i18n/language'
import { Button } from '../../ui/button'
import {
  agentMemory,
  changePreference,
  preferenceTopics,
  type AgentMemory,
  type PreferenceChange,
  type PreferenceChoice,
  type PreferenceTopic,
} from '../agentMemory'
import type { PreferenceProposal } from './index'
import { preferenceMessages } from './messages'

export function PreferenceEditor({
  busy = false,
  proposal,
  onChanged,
}: {
  busy?: boolean
  proposal?: PreferenceProposal
  onChanged?: (data: AgentMemory) => void
}) {
  const t = preferenceMessages[getCurrentLanguage()]
  const [memory, setMemory] = useState<AgentMemory>()
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [topic, setTopic] = useState<PreferenceTopic>('grouping')
  const [choice, setChoice] = useState<PreferenceChoice>('sidebar')
  const [note, setNote] = useState('')
  const [reload, setReload] = useState(0)
  const edit = (data: AgentMemory, target: PreferenceTopic) => {
    const rule = data.entries.find(r => r.topic === target)
    setTopic(target)
    setChoice(rule?.choice ?? (target === 'grouping' ? 'sidebar' : 'prefer'))
    setNote(rule?.note ?? '')
  }
  useEffect(() => {
    let active = true
    void agentMemory()
      .then(data => {
        if (active) {
          setMemory(data)
          edit(data, 'grouping')
        }
      })
      .catch(() => {
        if (active) setMessage(t.error)
      })
    return () => {
      active = false
    }
  }, [reload, t])
  const disabled = busy || saving || !memory
  const save = async (change: PreferenceChange) => {
    if (disabled || !memory) return
    setSaving(true)
    setMessage('')
    try {
      const data = await changePreference(memory.revision, change)
      setMemory(data)
      edit(data, change.topic)
      setMessage(t.saved)
      onChanged?.(data)
    } catch (error) {
      setMessage(error === 'cancelled' ? t.cancelled : t.error)
    } finally {
      setSaving(false)
    }
  }
  const choices: PreferenceChoice[] =
    topic === 'grouping' ? ['sidebar', 'folders', 'protect'] : ['prefer', 'avoid', 'protect']
  const input = 'block w-full rounded-lg border border-border bg-background p-2 text-sm'
  return (
    <section className="space-y-3 text-sm" aria-label={t.title}>
      <div className="flex items-center justify-between">
        <strong>{t.title}</strong>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || saving}
          onClick={() => {
            setMemory(undefined)
            setMessage('')
            setReload(n => n + 1)
          }}
        >
          {t.reload}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t.hint}</p>
      {message && <p role="status">{message}</p>}
      {memory && (
        <>
          {proposal && (
            <div className="rounded-lg border border-border p-2">
              {t.review} · {t[proposal.change.topic]} · {t[proposal.change.op]}{' '}
              {'choice' in proposal.change ? t[proposal.change.choice] : ''}
              {proposal.revision !== memory.revision ? (
                <p>{t.stale}</p>
              ) : (
                <Button
                  size="sm"
                  disabled={disabled}
                  onClick={() => {
                    const change = proposal.change
                    if (change.op === 'set') {
                      edit(memory, change.topic)
                      setChoice(change.choice)
                    } else void save(change)
                  }}
                >
                  {proposal.change.op === 'set' ? t.edit : t[proposal.change.op]}
                </Button>
              )}
            </div>
          )}
          {memory.entries.length === 0 && <p>{t.empty}</p>}
          {memory.entries.map(row => (
            <article key={row.topic} className="space-y-1 rounded-lg border border-border p-2">
              <strong>
                {t[row.topic]} · {t[row.choice]}
              </strong>
              <p className="text-xs text-muted-foreground">
                {t[row.origin]} · {t[row.paused ? 'paused' : 'active']} ·{' '}
                {new Date(row.at * 1000).toLocaleString()}
              </p>
              {row.note && <p className="break-words">{row.note}</p>}
              <div className="flex flex-wrap gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => edit(memory, row.topic)}
                >
                  {t.edit}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() =>
                    void save({ op: row.paused ? 'resume' : 'pause', topic: row.topic })
                  }
                >
                  {t[row.paused ? 'resume' : 'pause']}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => void save({ op: 'delete', topic: row.topic })}
                >
                  {t.delete}
                </Button>
              </div>
            </article>
          ))}
          <fieldset disabled={disabled} className="space-y-2">
            <label className="block">
              {t.topic}
              <select
                className={input}
                value={topic}
                onChange={e => edit(memory, e.target.value as PreferenceTopic)}
              >
                {preferenceTopics.map(key => (
                  <option key={key} value={key}>
                    {t[key]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              {t.choice}
              <select
                className={input}
                value={choice}
                onChange={e => setChoice(e.target.value as PreferenceChoice)}
              >
                {choices.map(key => (
                  <option key={key} value={key}>
                    {t[key]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              {t.note}
              <input
                className={input}
                maxLength={200}
                value={note}
                onChange={e => setNote(e.target.value)}
              />
            </label>
            <Button size="sm" onClick={() => void save({ op: 'set', topic, choice, note })}>
              {t.set}
            </Button>
          </fieldset>
          <p className="text-xs text-muted-foreground">{t.history}</p>
          {memory.undoTopic && (
            <div className="flex flex-wrap gap-1">
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() =>
                  memory.undoTopic && void save({ op: 'undo', topic: memory.undoTopic })
                }
              >
                {t.undo} · {t[memory.undoTopic]}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() =>
                  memory.undoTopic && void save({ op: 'discard', topic: memory.undoTopic })
                }
              >
                {t.discard}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
