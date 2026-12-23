import { useLayoutEffect, useRef } from 'react'
import { FilePlus, Files, Grid2X2, Import, PanelLeft } from 'lucide-react'
import { AppearancePresetPicker } from '@/components/settings/AppearancePresetPicker'
import { AiSetup, FileOptions, GuideToggle, SearchOptions, ShortcutOptions } from './GuideOptions'
import { SegmentedControl } from '@/components/ui/setting-components'
import { useI18n } from '@/lib/i18n'
import type { OnboardingState } from '@/lib/onboarding'
import { guideSteps, type PreferencesProps } from './guideSteps'

function LayoutOptions({ draft, setDraft }: PreferencesProps) {
  const { t } = useI18n()
  return (
    <>
      <div className="onboarding-row">
        {t('网格模式')}
        <SegmentedControl
          ariaLabel={t('网格模式')}
          value={draft.launchpadGridViewMode}
          onChange={launchpadGridViewMode => setDraft({ ...draft, launchpadGridViewMode })}
          options={[
            { value: 'paged', label: t('分页网格'), icon: <Grid2X2 size={15} /> },
            { value: 'scroll', label: t('侧栏分组'), icon: <PanelLeft size={15} /> },
          ]}
        />
      </div>
      <GuideToggle
        label={t('磁贴模式')}
        description={t('把启动台贴在桌面上，显示桌面时仍然可见。')}
        checked={draft.desktopTileEnabled}
        onChange={desktopTileEnabled => setDraft({ ...draft, desktopTileEnabled })}
      />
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
      <GuideToggle
        label={t('显示 Dock 栏')}
        description={t('把常用图标拖到底部，切换页面时也能看到。')}
        checked={draft.dockEnabled}
        onChange={dockEnabled => setDraft({ ...draft, dockEnabled })}
      />
      <GuideToggle
        label={t('抽屉模式')}
        description={t('点击启动台右上角的抽屉图标，按字母顺序浏览所有可见图标。')}
        checked={draft.drawerModeEnabled}
        onChange={drawerModeEnabled => setDraft({ ...draft, drawerModeEnabled })}
      />
    </>
  )
}

const importTips = [
  {
    icon: Files,
    label: '从桌面拖入',
    description: '也可以先进入启动台，再从桌面或资源管理器拖入文件、文件夹和快捷方式。',
  },
  {
    icon: FilePlus,
    label: '添加快捷入口',
    description: '右键点击启动台空白处，选择「添加快捷入口」，可以自定义名称、图标和目标路径。',
  },
  {
    icon: Import,
    label: '快捷导入',
    description: '以后安装了新应用，可以在「设置 → 图标库」里再次打开「快捷导入」。',
  },
]

function ImportTips() {
  const { t } = useI18n()
  return (
    <ul className="onboarding-tips">
      {importTips.map(({ icon: Icon, label, description }) => (
        <li key={label} className="flex items-start gap-3.5 text-sm">
          <Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
          <div>
            <h2 className="font-semibold">{t(label)}</h2>
            <p className="mt-1 leading-relaxed text-muted-foreground">{t(description)}</p>
          </div>
        </li>
      ))}
    </ul>
  )
}

interface GuideContentProps extends PreferencesProps {
  index: number
  saving: boolean
  initial: OnboardingState
}

function StepOptions({ index, saving, initial, draft, setDraft }: GuideContentProps) {
  switch (guideSteps[index].id) {
    case 'appearance':
      return (
        <div className="onboarding-presets">
          <AppearancePresetPicker
            original={initial.originalAppearance}
            current={draft.appearance}
            disabled={saving}
            saving={saving}
            onSelect={appearance => setDraft({ ...draft, appearance })}
          />
        </div>
      )
    case 'layout':
      return <LayoutOptions draft={draft} setDraft={setDraft} />
    case 'icons':
      return (
        <FileOptions
          draft={draft}
          setDraft={setDraft}
          defaultDirectory={initial.defaultDirectory}
        />
      )
    case 'shortcuts':
      return <ShortcutOptions draft={draft} setDraft={setDraft} />
    case 'search':
      return (
        <SearchOptions
          draft={draft}
          setDraft={setDraft}
          fileDialogSearchSupported={initial.fileDialogSearchSupported}
        />
      )
    case 'ai':
      return <AiSetup />
    case 'import':
      return <ImportTips />
  }
}

export function GuideContent(props: GuideContentProps) {
  const { t } = useI18n()
  const { index, saving } = props
  const step = guideSteps[index]
  const heading = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [index])

  return (
    <article className="onboarding-content">
      <div className="mx-auto w-full max-w-[29rem]">
        <h1
          id="welcome-title"
          ref={heading}
          tabIndex={-1}
          className="text-[clamp(1.6rem,2.6vw,2.1rem)] font-semibold leading-tight tracking-tight outline-none"
        >
          <span className="sr-only">
            {t('第 {current} 步，共 {total} 步', { current: index + 1, total: guideSteps.length })}
          </span>
          {t(step.title)}
        </h1>
        <p className="mt-2.5 text-sm leading-6 text-muted-foreground">{t(step.introduction)}</p>
        <fieldset className="onboarding-options min-w-0" disabled={saving}>
          <StepOptions {...props} />
        </fieldset>
      </div>
    </article>
  )
}
