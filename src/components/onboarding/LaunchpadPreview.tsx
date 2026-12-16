import { BriefcaseBusiness, ChevronDown, Grid2X2, Music2, Search, Star } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import type { OnboardingPreferences } from '@/lib/onboarding'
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

const gridApps = [
  ['Notion', notion],
  ['Slack', slack],
  ['Drive', drive],
  ['Todoist', todoist],
  ['Zoom', zoom],
  ['Figma', figma],
  ['Photoshop', photoshop],
  ['Obsidian', obsidian],
  ['Steam', steam],
  ['YouTube', youtube],
]
const dockApps = [
  ['Chrome', chrome],
  ['VS Code', vscode],
  ['Telegram', telegram],
  ['Spotify', spotify],
]

export function LaunchpadPreview({ preferences }: { preferences: OnboardingPreferences }) {
  const { t } = useI18n()
  const { iconSize, dockEnabled, launchpadGridViewMode, launchpadOpenFocusTarget } = preferences
  const sidebar = launchpadGridViewMode === 'scroll'
  const apps = dockEnabled ? gridApps : [...gridApps, ...dockApps]

  return (
    <div className="onboarding-preview">
      <div className="mb-3 flex items-baseline justify-between gap-2 text-muted-foreground">
        <span className="text-sm font-medium">{t('布局预览')}</span>
        <span className="text-right text-xs" aria-live="polite">
          {sidebar ? t('从侧栏跳转到不同分组') : t('通过底部圆点切换页面')}
        </span>
      </div>
      <div className="preview-window" data-size={iconSize} aria-hidden="true">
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
        <div className="flex min-w-0 flex-1 flex-col items-center py-[3cqw]">
          <div className="preview-search" data-focused={launchpadOpenFocusTarget === 'search'}>
            <Search />
            <span className="flex-1">{t('搜索应用和文件')}</span>
            {t('全部')}
            <ChevronDown />
          </div>
          <div className="grid w-full flex-1 grid-cols-5 content-evenly px-[4cqw]">
            {apps.map(([name, icon]) => (
              <div key={name} className="flex flex-col items-center gap-[0.8cqw]">
                <img src={icon} alt="" />
                <span className="preview-name">{name}</span>
              </div>
            ))}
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
      </div>
    </div>
  )
}
