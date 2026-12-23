import { useState, type PointerEventHandler } from 'react'
import { ArrowLeft, ArrowRight, Minus, X } from 'lucide-react'
import { emit } from '@tauri-apps/api/event'
import { applyAppearance } from '@/lib/appearance'
import { matchesAppearance } from '@/lib/appearancePresets'
import { applyTheme } from '@/lib/theme'
import { MAIN_WINDOW_APPEARANCE_SYNC_EVENT } from '@/lib/windowPersistent'
import { LogoIcon } from '@/components/Logo'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/lib/i18n'
import { finishOnboarding, type OnboardingState } from '@/lib/onboarding'
import { useIconStore } from '@/stores/iconStore'
import { GuideContent } from './GuideContent'
import { guideSteps } from './guideSteps'
import { LaunchpadPreview } from './LaunchpadPreview'
import './onboarding.css'

interface OnboardingPageProps {
  initial: OnboardingState
  onDragStart: PointerEventHandler<HTMLElement>
  onMinimize: () => void
  onClose: () => void
  onComplete: (openQuickImport: boolean) => void
}

type Action = 'skip' | 'enter' | 'import'

interface NavigationProps {
  index: number
  saving: Action | null
  onNavigate: (index: number) => void
  complete: (action: Action) => Promise<void>
}

type HeaderProps = NavigationProps &
  Pick<OnboardingPageProps, 'onDragStart' | 'onMinimize' | 'onClose'>

function GuideHeader({
  index,
  saving,
  onNavigate,
  complete,
  onDragStart,
  onMinimize,
  onClose,
}: HeaderProps) {
  const { t } = useI18n()
  return (
    <header className="onboarding-header" onPointerDown={onDragStart}>
      <div className="flex items-center gap-2.5 font-semibold tracking-tight">
        <LogoIcon size={28} className="pointer-events-none" />
        DesktopGo
      </div>
      <nav aria-label={t('引导步骤')} className="onboarding-nav">
        {guideSteps.map((step, position) => (
          <button
            key={step.id}
            type="button"
            aria-current={index === position ? 'step' : undefined}
            disabled={!!saving}
            onClick={() => onNavigate(position)}
          >
            {t(step.label)}
          </button>
        ))}
      </nav>
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          className="mr-2 text-muted-foreground"
          disabled={!!saving}
          title={t('跳过引导并放弃未保存的选择')}
          onClick={() => void complete('skip')}
        >
          {t('跳过引导')}
        </Button>
        <Button variant="ghost" size="icon" aria-label={t('最小化')} onClick={onMinimize}>
          <Minus />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="hover:bg-red-500/12 hover:text-red-500"
          aria-label={t('关闭')}
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
    </header>
  )
}

interface ActionsProps extends NavigationProps {
  saveError: string
  onSkipOnce: () => void
}

function GuideActions({
  index,
  saving,
  onNavigate,
  complete,
  saveError,
  onSkipOnce,
}: ActionsProps) {
  const { t } = useI18n()
  const last = index === guideSteps.length - 1
  return (
    <footer className="onboarding-actions">
      <div className="mx-auto w-full max-w-[29rem]">
        {saveError && (
          <p
            role="alert"
            className="mb-3 max-h-24 overflow-auto break-words text-sm text-destructive"
          >
            {t('设置保存失败，请稍后重试。')} {t(saveError)}
            <button className="ml-2 underline" onClick={onSkipOnce}>
              {t('仅本次跳过')}
            </button>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2.5">
          {index > 0 && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('上一步')}
              title={t('上一步')}
              disabled={!!saving}
              onClick={() => onNavigate(index - 1)}
            >
              <ArrowLeft />
            </Button>
          )}
          <Button
            variant="outline"
            className="h-11 grow px-3"
            disabled={!!saving}
            onClick={() => void complete('enter')}
          >
            {saving === 'enter' ? t('保存中...') : t('保存并进入')}
          </Button>
          {last ? (
            <Button
              className="h-11 grow-[2] px-3"
              disabled={!!saving}
              onClick={() => void complete('import')}
            >
              {saving === 'import' ? t('保存中...') : t('保存并选择应用')}
            </Button>
          ) : (
            <Button
              className="h-11 grow-[2] px-3"
              disabled={!!saving}
              onClick={() => onNavigate(index + 1)}
            >
              {t('下一步')}
              <ArrowRight />
            </Button>
          )}
        </div>
      </div>
    </footer>
  )
}

export default function OnboardingPage({
  initial,
  onDragStart,
  onMinimize,
  onClose,
  onComplete,
}: OnboardingPageProps) {
  const [index, setIndex] = useState(0)
  const [draft, setDraft] = useState(initial.preferences)
  const [saving, setSaving] = useState<Action | null>(null)
  const [saveError, setSaveError] = useState('')

  const complete = async (action: Action) => {
    if (saving) return
    setSaving(action)
    setSaveError('')
    try {
      await finishOnboarding(
        initial.preferences,
        action === 'skip' ? undefined : draft,
        action === 'import'
      )
    } catch (error) {
      console.error('Failed to save onboarding preferences:', error)
      setSaveError(error instanceof Error ? error.message : String(error))
      setSaving(null)
      return
    }

    if (action !== 'skip') {
      if (!matchesAppearance(initial.preferences.appearance, draft.appearance)) {
        applyTheme(draft.appearance.themeMode)
        applyAppearance(draft.appearance)
        void emit(MAIN_WINDOW_APPEARANCE_SYNC_EVENT, {}).catch(console.error)
      }
      const { hydrateSettings, fetchIcons, iconSize } = useIconStore.getState()
      await hydrateSettings().catch(error => console.error('Failed to refresh preferences:', error))
      if (useIconStore.getState().iconSize !== iconSize) void fetchIcons()
    }
    onComplete(action === 'import')
  }

  const navigation = { index, onNavigate: setIndex, saving, complete }
  return (
    <main
      className="onboarding h-full select-none bg-background text-foreground"
      aria-labelledby="welcome-title"
    >
      <GuideHeader
        {...navigation}
        onDragStart={onDragStart}
        onMinimize={onMinimize}
        onClose={onClose}
      />
      <div key={guideSteps[index].id} className="onboarding-body">
        <LaunchpadPreview topic={guideSteps[index].id} preferences={draft} />
        <GuideContent
          initial={initial}
          index={index}
          saving={!!saving}
          draft={draft}
          setDraft={setDraft}
        />
        <GuideActions {...navigation} saveError={saveError} onSkipOnce={() => onComplete(false)} />
      </div>
    </main>
  )
}
