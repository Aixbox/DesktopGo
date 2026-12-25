import { createPortal } from 'react-dom'
import { useState } from 'react'
import { Copy, GitCompare, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useToast } from '@/components/ui/toast'
import { translate } from '@/lib/i18n'
import { readLayoutStrict } from '../icon-grid/services/layoutStore'
import { LayoutNameDialog } from './LayoutNameDialog'
import {
  formatLayoutVersionTime,
  type LayoutLibraryScope,
  type LayoutVersionMeta,
} from './layoutLibrary'
import { libraryText as t } from './messages'
import { compareLayouts, comparisonText, readVersion, saveNamed } from './versions'
import { libraryContext, type LibraryContext } from '../ai/resources/library/context'

interface Props {
  scope: LayoutLibraryScope
  version: LayoutVersionMeta
  versions: LayoutVersionMeta[]
  reload: () => void
  onAsk?: (context: LibraryContext) => void
}
export function VersionActions({ scope, version, versions, reload, onAsk }: Props) {
  const toast = useToast()
  const [copy, setCopy] = useState(false)
  const [compare, setCompare] = useState(false)
  const [other, setOther] = useState('')
  const [summary, setSummary] = useState('')
  const [busy, setBusy] = useState(false)
  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toast.error(String(error), { key: 'layout-library', title: translate('布局库') })
    } finally {
      setBusy(false)
    }
  }
  const label = (v: LayoutVersionMeta) => v.name || formatLayoutVersionTime(v.createdAt)
  const icon = 'h-7 w-7 shrink-0 p-1.5'
  return (
    <>
      <Button
        variant="ghost"
        className={icon}
        title={t('复制为新布局')}
        aria-label={t('复制为新布局')}
        onClick={() => setCopy(true)}
      >
        <Copy />
      </Button>
      <Button
        variant="ghost"
        className={icon}
        title={t('比较布局')}
        aria-label={t('比较布局')}
        onClick={() => {
          setSummary('')
          setCompare(true)
        }}
      >
        <GitCompare />
      </Button>
      {onAsk && (
        <Button
          variant="ghost"
          className={icon}
          title={t('询问助手')}
          aria-label={t('询问助手')}
          onClick={() => onAsk(libraryContext(scope, version))}
        >
          <Sparkles />
        </Button>
      )}
      {copy &&
        createPortal(
          <LayoutNameDialog
            title={t('复制为新布局')}
            description={t('给这份布局起个名字。')}
            confirmLabel={translate('保存')}
            initialName={version.name ?? ''}
            onCancel={() => setCopy(false)}
            onConfirm={name =>
              run(async () => {
                await saveNamed(scope, name, version)
                setCopy(false)
                reload()
              })
            }
          />,
          document.body
        )}
      {compare &&
        createPortal(
          <div
            role="dialog"
            aria-label={t('比较布局')}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/30"
          >
            <div className="w-96 space-y-3 rounded-xl border bg-card p-4 text-sm shadow-xl">
              <h3 className="truncate font-medium">
                {t('比较布局')} · {label(version)}
              </h3>
              <select
                disabled={busy}
                aria-label={t('比较布局')}
                value={other}
                onChange={e => {
                  setOther(e.target.value)
                  setSummary('')
                }}
                className="w-full rounded-md border bg-background p-2"
              >
                <option value="">{t('与当前布局比较')}</option>
                {versions
                  .filter(v => v.id !== version.id)
                  .map(v => (
                    <option key={v.id} value={v.id}>
                      {label(v)} · {v.id.slice(0, 6)}
                    </option>
                  ))}
              </select>
              <p role="status">{summary}</p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setCompare(false)}>
                  {translate('取消')}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const target = versions.find(v => v.id === other)
                      if (other && !target) throw new Error(t('已更改或不可用，请重新预览。'))
                      const [before, after] = await Promise.all([
                        target
                          ? readVersion(scope, target).then(v => v.layout)
                          : readLayoutStrict(scope),
                        readVersion(scope, version),
                      ])
                      setSummary(
                        `${target ? label(target) : translate('当前布局')} → ${label(version)}：${comparisonText(compareLayouts(before, after.layout))}`
                      )
                    })
                  }
                >
                  {t('比较布局')}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
