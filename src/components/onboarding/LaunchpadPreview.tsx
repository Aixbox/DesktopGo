import { useState, type CSSProperties } from 'react'
import {
  Archive,
  ArrowRight,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  FileText,
  Folder,
  Grid2X2,
  Music2,
  Search,
  FolderOpen,
  Star,
  Link2,
  X,
} from 'lucide-react'
import { formatShortcutForDisplay } from '@/components/settings/shortcut'
import { SegmentedControl } from '@/components/ui/setting-components'
import { useI18n } from '@/lib/i18n'
import { AppearanceBackdrop } from '@/components/settings/AppearancePresetPicker'
import { FOREGROUND_TONE_COLOR, LABEL_TONE_TEXT_SHADOW } from '@/lib/appearancePolicy'
import type { OnboardingPreferences } from '@/lib/onboarding'
import type { GuideStep } from './guideSteps'
import chrome from '../../../website/assets/apps/chrome.svg'
import drive from '../../../website/assets/apps/google-drive-2020.svg'
import figma from '../../../website/assets/apps/figma.svg'
import notion from '../../../website/assets/apps/notion-icon.svg'
import obsidian from '../../../website/assets/apps/obsidian-icon.svg'
import photoshop from '../../../website/assets/apps/adobe-photoshop.svg'
import slack from '../../../website/assets/apps/slack-icon.svg'
import spotify from '../../../website/assets/apps/spotify-icon.svg'
import steam from '../../../website/assets/apps/steam.svg'
import telegram from '../../../website/assets/apps/telegram.svg'
import todoist from '../../../website/assets/apps/todoist-icon.svg'
import vscode from '../../../website/assets/apps/visual-studio-code.svg'
import youtube from '../../../website/assets/apps/youtube-icon.svg'
import zoom from '../../../website/assets/apps/zoom-icon.svg'

type App = [name: string, icon: string]
const dockApps: App[] = [
  ['Chrome', chrome],
  ['VS Code', vscode],
  ['Telegram', telegram],
  ['Spotify', spotify],
]
const groups: { label: string; apps: App[] }[] = [
  {
    label: '办公',
    apps: [
      ['Notion', notion],
      ['Drive', drive],
    ],
  },
  {
    label: '团队',
    apps: [
      ['Slack', slack],
      ['Zoom', zoom],
    ],
  },
  {
    label: '设计',
    apps: [
      ['Figma', figma],
      ['Photoshop', photoshop],
    ],
  },
  {
    label: '效率',
    apps: [
      ['Todoist', todoist],
      ['Obsidian', obsidian],
    ],
  },
  {
    label: '娱乐',
    apps: [
      ['Steam', steam],
      ['YouTube', youtube],
    ],
  },
]

interface PreviewProps {
  topic: GuideStep['id']
  preferences: OnboardingPreferences
}

interface GridPreviewProps {
  preferences: OnboardingPreferences
  grouped: boolean
}

function PreviewIcons({ preferences, grouped }: GridPreviewProps) {
  const { t } = useI18n()
  const visibleGroups = preferences.dockEnabled
    ? groups
    : [...groups, { label: '常用', apps: dockApps }]
  return visibleGroups.map(({ label, apps }) => {
    if (grouped) {
      return (
        <div key={label} className="flex flex-col items-center gap-[0.8cqw]">
          <div className="preview-folder">
            {apps.map(([name, icon]) => (
              <img key={name} src={icon} alt="" />
            ))}
          </div>
          <span className="preview-name">{t(label)}</span>
        </div>
      )
    }
    return apps.map(([name, icon]) => (
      <div key={name} className="flex flex-col items-center gap-[0.8cqw]">
        <img src={icon} alt="" />
        <span className="preview-name">{name}</span>
      </div>
    ))
  })
}

function GridPreview({ preferences, grouped }: GridPreviewProps) {
  const { t } = useI18n()
  const sidebar = preferences.launchpadGridViewMode === 'scroll'
  const { dockEnabled } = preferences
  return (
    <>
      {sidebar && (
        <div className="preview-sidebar">
          <span className="accent-tonal">
            <Grid2X2 />
            {t('全部')}
          </span>
          <span>
            <BriefcaseBusiness />
            {t('工作')}
          </span>
          <span>
            <Music2 />
            {t('影音')}
          </span>
          <span>
            <Star />
            {t('收藏')}
          </span>
        </div>
      )}
      <div className="relative flex min-w-0 flex-1 flex-col items-center py-[3cqw]">
        {preferences.drawerModeEnabled && (
          <span className="preview-drawer">
            <Archive />
          </span>
        )}
        <div
          className="preview-search"
          data-focused={preferences.launchpadOpenFocusTarget === 'search'}
        >
          <Search />
          <span className="flex-1">{t('搜索应用和文件')}</span>
          {t('全部类型')}
          <ChevronDown />
        </div>
        <div className="grid w-full flex-1 grid-cols-5 content-evenly px-[4cqw]">
          <PreviewIcons preferences={preferences} grouped={grouped} />
        </div>
        {!sidebar && (
          <div className="mb-[1.8cqw] flex gap-[1cqw]">
            <span className="h-[1cqw] w-[3cqw] rounded-full bg-white shadow-sm" />
            <span className="size-[1cqw] rounded-full bg-white/50 shadow-sm" />
            <span className="size-[1cqw] rounded-full bg-white/50 shadow-sm" />
          </div>
        )}
        {dockEnabled && (
          <div className="preview-dock">
            {dockApps.map(([name, icon]) => (
              <img key={name} src={icon} alt="" />
            ))}
          </div>
        )}
      </div>
    </>
  )
}

function SearchExample({ standalone = false }: { standalone?: boolean }) {
  const { t } = useI18n()
  return (
    <div className="m-auto flex w-[78cqw] flex-col gap-[2cqw]">
      <div className="preview-search w-full!" data-focused="true">
        <Search />
        <span className="flex-1">vscode</span>
        {standalone ? (
          <X />
        ) : (
          <>
            {t('全部类型')}
            <ChevronDown />
          </>
        )}
      </div>
      <div className="preview-panel">
        {!standalone && (
          <div className="font-medium text-muted-foreground">
            <span className="accent-foreground">{t('全部')}</span>
            {t('快捷入口')}
            <span>{t('文件')}</span>
          </div>
        )}
        <div className="accent-tonal font-medium">
          <img src={vscode} alt="" />
          Visual Studio Code
          <span className="ml-auto text-[2cqw]">{t('最佳匹配')}</span>
        </div>
        <div>
          <Folder />
          .vscode
        </div>
        <div>
          <FileText />
          vscode-settings.json
        </div>
      </div>
    </div>
  )
}

function DialogSearchExample() {
  const { t } = useI18n()
  return (
    <div className="preview-dialog m-auto flex w-[80cqw] flex-col items-center">
      <div className="preview-panel w-full">
        <div className="justify-between font-semibold">
          {t('打开')}
          <X />
        </div>
        <div className="accent-tonal">
          <FolderOpen />
          {t('文档')}
        </div>
        <div>
          <Folder />
          DesktopGo
        </div>
        <div>
          <FileText />
          notes.txt
        </div>
        <div className="justify-end border-t border-border">
          <span className="accent-tonal rounded-md px-[2cqw] py-[0.8cqw]">{t('打开')}</span>
          {t('取消')}
        </div>
      </div>
      <div className="preview-search" data-focused="true">
        <Search />
        <span className="flex-1">DesktopGo</span>
        <X />
      </div>
    </div>
  )
}

function ImportExample() {
  const { t } = useI18n()
  return (
    <div className="preview-panel m-auto w-[66cqw]">
      <div className="font-semibold">{t('快捷导入应用')}</div>
      {dockApps.map(([name, icon]) => (
        <div key={name}>
          <span className="preview-check" data-checked={name !== 'Telegram'}>
            {name !== 'Telegram' && <Check />}
          </span>
          <img src={icon} alt="" />
          {name}
        </div>
      ))}
    </div>
  )
}

function ShortcutHint({ shortcut, label }: { shortcut: string; label: string }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 font-medium">
      <span className="inline-flex max-w-full flex-wrap justify-center gap-1.5">
        {formatShortcutForDisplay(shortcut)
          .split(' + ')
          .map((key, index) => (
            <span key={index} className="inline-flex items-center gap-1.5">
              {index > 0 && <span className="text-muted-foreground">+</span>}
              <kbd>{key}</kbd>
            </span>
          ))}
      </span>
      {label}
    </div>
  )
}

function FileExample({ move }: { move: boolean }) {
  const { t } = useI18n()
  const Target = move ? FolderOpen : Link2
  return (
    <div className="preview-panel preview-file-flow m-auto flex items-center justify-evenly">
      <div>
        <FileText />
        {t('桌面')}
      </div>
      <ArrowRight />
      <div>
        <Target />
        {move ? t('导入文件夹') : t('快捷入口')}
      </div>
    </div>
  )
}

const previewLabels: Record<GuideStep['id'], string> = {
  appearance: '外观预览',
  layout: '布局预览',
  icons: '拖入文件示例',
  shortcuts: '打开启动台时',
  search: '独立搜索框预览',
  ai: 'AI 整理示例',
  import: '快捷导入示例',
}

function Scene({ topic, preferences, after }: PreviewProps & { after: boolean }) {
  if (topic === 'icons') return <FileExample move={preferences.moveDroppedFiles} />
  if (topic === 'search')
    return preferences.fileDialogSearchEnabled ? (
      <DialogSearchExample />
    ) : (
      <SearchExample standalone />
    )
  if (topic === 'import') return <ImportExample />
  if (topic === 'shortcuts' && preferences.launchpadOpenFocusTarget === 'search')
    return <SearchExample />
  return <GridPreview preferences={preferences} grouped={topic === 'ai' && after} />
}

export function LaunchpadPreview({ preferences, topic }: PreviewProps) {
  const { t } = useI18n()
  const [comparison, setComparison] = useState<'before' | 'after'>('after')
  const { appearance, iconSize, launchpadGridViewMode } = preferences
  const companion = topic === 'search' && preferences.fileDialogSearchEnabled
  const previewStyle = {
    '--preview-accent': appearance.accentColor || 'var(--primary)',
    '--preview-label': appearance.backgroundImage
      ? FOREGROUND_TONE_COLOR[appearance.labelTone]
      : 'var(--foreground)',
    '--preview-shadow': appearance.backgroundImage
      ? LABEL_TONE_TEXT_SHADOW[appearance.labelTone]
      : 'none',
  } as CSSProperties
  return (
    <figure className="onboarding-demo">
      <div className="onboarding-preview">
        <div className="mb-3 flex items-baseline justify-between gap-2 text-muted-foreground">
          <span className="shrink-0 text-sm font-medium">
            {companion ? t('伴随搜索预览') : t(previewLabels[topic])}
          </span>
          {topic === 'layout' && (
            <span className="text-right text-xs" aria-live="polite">
              {launchpadGridViewMode === 'scroll'
                ? t('点击侧栏分组切换内容')
                : t('通过底部圆点切换页面')}
            </span>
          )}
        </div>
        <div
          className="preview-window"
          style={previewStyle}
          data-size={iconSize}
          data-theme={appearance.themeMode}
          aria-hidden="true"
        >
          <span className="absolute inset-0 -z-10">
            <AppearanceBackdrop profile={appearance} scale={0.42} />
          </span>
          <Scene topic={topic} preferences={preferences} after={comparison === 'after'} />
        </div>
      </div>
      <PreviewCaption
        topic={topic}
        preferences={preferences}
        comparison={comparison}
        setComparison={setComparison}
      />
    </figure>
  )
}

function PreviewCaption({
  topic,
  preferences,
  comparison,
  setComparison,
}: PreviewProps & {
  comparison: 'before' | 'after'
  setComparison: (value: 'before' | 'after') => void
}) {
  const { t } = useI18n()
  const { launchpadOpenFocusTarget, fileDialogSearchEnabled } = preferences
  return (
    <figcaption className="flex flex-col items-center gap-2.5 text-center text-sm">
      {topic === 'appearance' && (
        <p className="text-muted-foreground">{t('右键点击启动台空白处，即可打开设置。')}</p>
      )}
      {topic === 'layout' && (
        <p aria-live="polite">
          {preferences.desktopTileEnabled
            ? t('磁贴模式下，启动台会保留在桌面层。')
            : t('长按图标拖动排序，拖到另一个图标上即可创建文件夹。')}
        </p>
      )}
      {topic === 'icons' && (
        <p aria-live="polite">
          {preferences.moveDroppedFiles
            ? t('确认导入后，文件会从桌面移到导入文件夹。')
            : t('启动台添加快捷入口，文件仍在桌面上。')}
        </p>
      )}
      {topic === 'shortcuts' && (
        <>
          <ShortcutHint shortcut={preferences.launchpadShortcut} label={t('随时呼出启动台')} />
          <p aria-live="polite" className="text-muted-foreground">
            {launchpadOpenFocusTarget === 'search'
              ? t('打开启动台后，可以直接输入关键词。')
              : t('打开启动台后，点击顶部搜索栏开始搜索。')}
          </p>
        </>
      )}
      {topic === 'search' && (
        <>
          <ShortcutHint shortcut={preferences.searchShortcut} label={t('打开独立搜索框')} />
          {fileDialogSearchEnabled && (
            <p className="text-muted-foreground" aria-live="polite">
              {t('在对话框下方搜索，选择结果即可切换到对应文件夹。')}
            </p>
          )}
        </>
      )}
      {topic === 'ai' && (
        <>
          <SegmentedControl
            ariaLabel={t('对比整理效果')}
            value={comparison}
            onChange={setComparison}
            options={[
              { value: 'before', label: t('整理前') },
              { value: 'after', label: t('整理后') },
            ]}
          />
          <p className="text-muted-foreground" aria-live="polite">
            {comparison === 'before'
              ? t('每个图标在网格中单独显示。')
              : t('网格里的图标已按用途归入文件夹。')}
          </p>
        </>
      )}
      {topic === 'import' && (
        <p className="text-muted-foreground">
          {t('在设置首页点击「重新打开引导页」，可以随时回看。')}
        </p>
      )}
    </figcaption>
  )
}
