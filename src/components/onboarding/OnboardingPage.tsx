import { useState, type PointerEventHandler } from 'react'
import { ArrowRight, Grid2X2, Minus, PanelLeft, Search, X } from 'lucide-react'
import { LogoIcon } from '@/components/Logo'
import { formatShortcutForDisplay } from '@/components/settings/shortcut'
import { Button } from '@/components/ui/button'
import { SegmentedControl, SwitchButton } from '@/components/ui/setting-components'
import { useI18n } from '@/lib/i18n'
import { finishOnboarding, type OnboardingState } from '@/lib/onboarding'
import { useIconStore } from '@/stores/iconStore'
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

export default function OnboardingPage({
  initial,
  onDragStart,
  onMinimize,
  onClose,
  onComplete,
}: OnboardingPageProps) {
  const { t } = useI18n()
  const [draft, setDraft] = useState(initial.preferences)
  const [saving, setSaving] = useState<Action | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)

  const complete = async (action: Action) => {
    if (saving) return
    setSaving(action)
    setSaveFailed(false)
    try {
      await finishOnboarding(initial.preferences, action === 'skip' ? undefined : draft)
    } catch (error) {
      console.error('Failed to save onboarding preferences:', error)
      setSaveFailed(true)
      setSaving(null)
      return
    }

    if (action !== 'skip') {
      const { hydrateSettings, fetchIcons, iconSize } = useIconStore.getState()
      await hydrateSettings().catch(error => console.error('Failed to refresh preferences:', error))
      if (useIconStore.getState().iconSize !== iconSize) void fetchIcons()
    }
    onComplete(action === 'import')
  }

  return (
    <main
      className="onboarding h-full select-none bg-background text-foreground"
      aria-labelledby="welcome-title"
    >
      <header
        className="onboarding-header flex items-center justify-between"
        onPointerDown={onDragStart}
      >
        <div className="flex items-center gap-2.5 font-semibold tracking-tight">
          <LogoIcon size={28} className="pointer-events-none" />
          DesktopGo
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            className="mr-2 text-muted-foreground"
            disabled={!!saving}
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

      <figure className="onboarding-demo">
        <LaunchpadPreview preferences={draft} />
        <figcaption className="flex flex-col items-center gap-2.5 text-center">
          <div className="flex flex-wrap items-center justify-center gap-3 text-sm font-medium">
            <span className="inline-flex items-center gap-1.5">
              {formatShortcutForDisplay(initial.shortcut)
                .split(' + ')
                .map((key, index) => (
                  <span key={key} className="inline-flex items-center gap-1.5">
                    {index > 0 && <span className="text-muted-foreground">+</span>}
                    <kbd>{key}</kbd>
                  </span>
                ))}
            </span>
            {t('随时呼出启动台')}
          </div>
          <p className="text-sm text-muted-foreground">
            {t('右键点击启动台空白处，即可打开设置。')}
          </p>
        </figcaption>
      </figure>

      <section className="onboarding-setup">
        <div className="mx-auto w-full max-w-[29rem]">
          <h1
            id="welcome-title"
            className="text-[clamp(1.6rem,2.6vw,2.1rem)] font-semibold leading-tight tracking-tight"
          >
            {t('设置你的启动台')}
          </h1>
          <p className="mt-2.5 text-sm leading-6 text-muted-foreground">
            {t('从这里打开常用应用，快速查找文件和文件夹。')}
          </p>

          <fieldset className="onboarding-options" disabled={!!saving}>
            <div className="onboarding-row">
              {t('网格模式')}
              <SegmentedControl
                ariaLabel={t('网格模式')}
                value={draft.launchpadGridViewMode}
                onChange={launchpadGridViewMode => setDraft({ ...draft, launchpadGridViewMode })}
                options={[
                  { value: 'paged', label: t('分页网格'), icon: <Grid2X2 size={15} /> },
                  { value: 'scroll', label: t('侧栏滚动'), icon: <PanelLeft size={15} /> },
                ]}
              />
            </div>
            <div className="onboarding-row">
              {t('图标大小')}
              <SegmentedControl
                ariaLabel={t('图标大小')}
                value={draft.iconSize}
                onChange={iconSize => setDraft({ ...draft, iconSize })}
                options={[
                  { value: 'small', label: t('小') },
                  { value: 'medium', label: t('中') },
                  { value: 'large', label: t('大') },
                ]}
              />
            </div>
            <div className="onboarding-row">
              {t('打开启动台时')}
              <SegmentedControl
                ariaLabel={t('打开启动台时')}
                value={draft.launchpadOpenFocusTarget}
                onChange={launchpadOpenFocusTarget =>
                  setDraft({ ...draft, launchpadOpenFocusTarget })
                }
                options={[
                  { value: 'launchpad', label: t('显示图标'), icon: <Grid2X2 size={15} /> },
                  { value: 'search', label: t('聚焦搜索栏'), icon: <Search size={15} /> },
                ]}
              />
            </div>
            <label className="onboarding-row cursor-pointer">
              <span>
                {t('显示 Dock 栏')}
                <span className="mt-1 block text-xs font-normal leading-5 text-muted-foreground">
                  {t('把常用图标拖到底部，切换页面时也能看到。')}
                </span>
              </span>
              <SwitchButton
                checked={draft.dockEnabled}
                onChange={dockEnabled => setDraft({ ...draft, dockEnabled })}
              />
            </label>
          </fieldset>

          <div className="onboarding-actions">
            {saveFailed ? (
              <p role="alert" className="mb-4 text-sm text-destructive">
                {t('设置保存失败，请稍后重试。')}
                <button className="ml-2 underline" onClick={() => onComplete(false)}>
                  {t('仅本次跳过')}
                </button>
              </p>
            ) : (
              <p className="mb-4 text-sm leading-6 text-muted-foreground">
                {t('从已安装的应用中选择要导入的图标，也可以稍后拖入文件或快捷方式。')}
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <Button
                variant="outline"
                className="h-11 grow"
                disabled={!!saving}
                onClick={() => void complete('enter')}
              >
                {saving === 'enter' ? t('保存中...') : t('保存并进入')}
              </Button>
              <Button
                className="h-11 grow-[2]"
                disabled={!!saving}
                onClick={() => void complete('import')}
              >
                {saving === 'import' ? t('保存中...') : t('保存并选择应用')}
                <ArrowRight />
              </Button>
            </div>
          </div>
        </div>
      </section>
    </main>
  )
}
