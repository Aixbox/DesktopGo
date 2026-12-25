import { useState } from 'react'
import { Button } from '../../ui/button'
import { openShortcutSettings } from '../../../lib/launchpadShortcut'
import { describeSetting, publicValue } from '../settings/index'
import { shortcuts, type Observations } from './index'

import { recoveryLabels } from './labels'

/** W08: pass the latest read of both bindings, not the proposed values. */
export function ShortcutRecovery({
  live,
  language,
}: {
  live: Observations
  language: keyof typeof recoveryLabels
}) {
  const t = recoveryLabels[language]
  const [failed, setFailed] = useState(false)
  return (
    <section role="alert" className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <p>{t.warning}</p>
      {shortcuts.map(key => {
        const status = live[key],
          info = describeSetting(key)
        const display = (v: unknown) => String(publicValue(key, v) ?? t.unknown)
        return (
          <div key={key}>
            <strong>{language === 'zh' ? info.name : info.englishName}</strong>
            <p className="break-words text-muted-foreground">
              {t.saved}: {display(status?.saved)} · {t.active}:{' '}
              {status?.effective === null ? t.none : display(status?.effective)}
            </p>
          </div>
        )
      })}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void openShortcutSettings().catch(() => setFailed(true))}
      >
        {t.open}
      </Button>
      {failed && <p>{t.fallback}</p>}
    </section>
  )
}
