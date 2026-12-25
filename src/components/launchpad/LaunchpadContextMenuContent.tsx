import { translate } from '@/lib/i18n'
import { useIconStore } from '@/stores/iconStore'
import type { IconSize, LaunchpadGridViewMode, TitleLineCount, WindowMode } from '@/types'
import {
  Bot,
  ClipboardPaste,
  FilePlus,
  FileSpreadsheet,
  FileCode,
  FileText,
  FileType2,
  Folder,
  FolderCog,
  LayoutTemplate,
  Library,
  ListChecks,
  MonitorCog,
  PanelsTopLeft,
  Plus,
  Presentation,
  Rows3,
  Save,
  Scaling,
  Settings,
  Wallpaper,
  type LucideIcon,
} from 'lucide-react'
import {
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from '@/components/ui/context-menu'

type MenuOption<T extends string> = {
  label: string
  value: T
}

const MENU_ICON_CLASS = 'h-4 w-4 shrink-0 text-muted-foreground'

const ICON_SIZE_OPTIONS: MenuOption<IconSize>[] = [
  { label: '大图标', value: 'large' },
  { label: '中图标', value: 'medium' },
  { label: '小图标', value: 'small' },
]

const WINDOW_MODE_OPTIONS: MenuOption<WindowMode>[] = [
  { label: '全屏', value: 'fullscreen' },
  { label: '大窗口', value: 'large' },
  { label: '中窗口', value: 'medium' },
]

const TITLE_LINE_OPTIONS: MenuOption<TitleLineCount>[] = [
  { label: '单行标题', value: 'one' },
  { label: '双行标题', value: 'two' },
]

const GRID_VIEW_MODE_OPTIONS: MenuOption<LaunchpadGridViewMode>[] = [
  { label: '分页网格', value: 'paged' },
  { label: '侧栏分组', value: 'scroll' },
]

interface MenuRadioSubProps<T extends string> {
  label: string
  icon: LucideIcon
  value: T
  options: MenuOption<T>[]
  onValueChange: (value: T) => void
}

function MenuRadioSub<T extends string>({
  label,
  icon: Icon,
  value,
  options,
  onValueChange,
}: MenuRadioSubProps<T>) {
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="gap-2">
        <Icon className={MENU_ICON_CLASS} aria-hidden="true" />
        <span>{translate(label)}</span>
      </ContextMenuSubTrigger>
      <ContextMenuSubContent className="w-44">
        <ContextMenuRadioGroup
          value={value}
          onValueChange={nextValue => onValueChange(nextValue as T)}
        >
          {options.map(option => (
            <ContextMenuRadioItem key={option.value} value={option.value}>
              {translate(option.label)}
            </ContextMenuRadioItem>
          ))}
        </ContextMenuRadioGroup>
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

interface LaunchpadContextMenuContentProps {
  desktopTileEnabled: boolean
  desktopTileBusy: boolean
  onToggleDesktopTile: () => void
  onAiOrganize: () => void
  addIconDisabled: boolean
  onAddIcon: () => void
  onPaste: () => void
  onCreateNewFile: (kind: NewFileMenuKind) => void
  onSelectIcons: () => void
  onOpenLayoutLibrary: () => void
  onSaveLayout: () => void
  onOpenSettings: () => void
}

type NewFileMenuKind = 'folder' | 'text' | 'markdown' | 'word' | 'excel' | 'powerpoint'

export function LaunchpadContextMenuContent({
  desktopTileEnabled,
  desktopTileBusy,
  onToggleDesktopTile,
  onAiOrganize,
  addIconDisabled,
  onAddIcon,
  onPaste,
  onCreateNewFile,
  onSelectIcons,
  onOpenLayoutLibrary,
  onSaveLayout,
  onOpenSettings,
}: LaunchpadContextMenuContentProps) {
  const {
    iconSize,
    setIconSize,
    windowMode,
    setWindowMode,
    titleLineCount,
    setTitleLineCount,
    launchpadGridViewMode,
    setLaunchpadGridViewMode,
    iconContextMenuMode,
    setIconContextMenuMode,
  } = useIconStore()

  return (
    <ContextMenuContent className="w-44">
      <ContextMenuCheckboxItem
        className="gap-2 whitespace-nowrap"
        checked={desktopTileEnabled}
        disabled={desktopTileBusy}
        onCheckedChange={onToggleDesktopTile}
      >
        <Wallpaper className={MENU_ICON_CLASS} aria-hidden="true" />
        {translate('磁贴模式')}
      </ContextMenuCheckboxItem>
      <ContextMenuItem className="gap-2" onSelect={onAiOrganize}>
        <Bot className={MENU_ICON_CLASS} aria-hidden="true" />
        {translate('AI 助手')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <MenuRadioSub
        label="图标大小"
        icon={Scaling}
        value={iconSize}
        options={ICON_SIZE_OPTIONS}
        onValueChange={setIconSize}
      />
      <MenuRadioSub
        label="窗口大小"
        icon={MonitorCog}
        value={windowMode}
        options={WINDOW_MODE_OPTIONS}
        onValueChange={setWindowMode}
      />
      <MenuRadioSub
        label="标题行数"
        icon={Rows3}
        value={titleLineCount}
        options={TITLE_LINE_OPTIONS}
        onValueChange={setTitleLineCount}
      />
      <MenuRadioSub
        label="网格模式"
        icon={PanelsTopLeft}
        value={launchpadGridViewMode}
        options={GRID_VIEW_MODE_OPTIONS}
        onValueChange={setLaunchpadGridViewMode}
      />

      <ContextMenuSub>
        <ContextMenuSubTrigger className="gap-2">
          <FilePlus className={MENU_ICON_CLASS} aria-hidden="true" />
          {translate('新建')}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="w-52">
          <ContextMenuItem className="gap-2" onSelect={() => onCreateNewFile('folder')}>
            <Folder className={MENU_ICON_CLASS} aria-hidden="true" />
            {translate('文件夹')}
          </ContextMenuItem>
          <ContextMenuItem className="gap-2" onSelect={() => onCreateNewFile('text')}>
            <FileText className={MENU_ICON_CLASS} aria-hidden="true" />
            {translate('文本文档（txt）')}
          </ContextMenuItem>
          <ContextMenuItem className="gap-2" onSelect={() => onCreateNewFile('markdown')}>
            <FileCode className={MENU_ICON_CLASS} aria-hidden="true" />
            {translate('Markdown 文档（md）')}
          </ContextMenuItem>
          <ContextMenuItem className="gap-2" onSelect={() => onCreateNewFile('word')}>
            <FileType2 className={MENU_ICON_CLASS} aria-hidden="true" />
            {translate('Microsoft Word 文档')}
          </ContextMenuItem>
          <ContextMenuItem className="gap-2" onSelect={() => onCreateNewFile('excel')}>
            <FileSpreadsheet className={MENU_ICON_CLASS} aria-hidden="true" />
            {translate('Microsoft Excel 工作表')}
          </ContextMenuItem>
          <ContextMenuItem className="gap-2" onSelect={() => onCreateNewFile('powerpoint')}>
            <Presentation className={MENU_ICON_CLASS} aria-hidden="true" />
            {translate('Microsoft PowerPoint 演示文稿')}
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>

      <ContextMenuSeparator />
      <ContextMenuItem className="gap-2" disabled={addIconDisabled} onSelect={onPaste}>
        <ClipboardPaste className={MENU_ICON_CLASS} aria-hidden="true" />
        {translate('粘贴')}
      </ContextMenuItem>
      <ContextMenuItem className="gap-2" disabled={addIconDisabled} onSelect={onAddIcon}>
        <Plus className={MENU_ICON_CLASS} aria-hidden="true" />
        {translate('添加快捷入口')}
      </ContextMenuItem>
      <ContextMenuItem className="gap-2" onSelect={onSelectIcons}>
        <ListChecks className={MENU_ICON_CLASS} aria-hidden="true" />
        {translate('批量选择图标')}
      </ContextMenuItem>
      <ContextMenuSub>
        <ContextMenuSubTrigger className="gap-2">
          <LayoutTemplate className={MENU_ICON_CLASS} aria-hidden="true" />
          {translate('布局')}
        </ContextMenuSubTrigger>
        <ContextMenuSubContent className="w-48">
          <ContextMenuItem className="gap-2" onSelect={onOpenLayoutLibrary}>
            <Library className={MENU_ICON_CLASS} aria-hidden="true" />
            {translate('布局库')}
          </ContextMenuItem>
          <ContextMenuItem className="gap-2" onSelect={onSaveLayout}>
            <Save className={MENU_ICON_CLASS} aria-hidden="true" />
            {translate('保存当前布局')}
          </ContextMenuItem>
        </ContextMenuSubContent>
      </ContextMenuSub>
      <ContextMenuSeparator />
      <ContextMenuCheckboxItem
        className="gap-2 whitespace-nowrap"
        checked={iconContextMenuMode === 'system'}
        onCheckedChange={checked => {
          setIconContextMenuMode(checked ? 'system' : 'custom')
        }}
      >
        <FolderCog className={MENU_ICON_CLASS} aria-hidden="true" />
        {translate('图标原生菜单')}
      </ContextMenuCheckboxItem>
      <ContextMenuSeparator />
      <ContextMenuItem className="gap-2" onSelect={onOpenSettings}>
        <Settings className={MENU_ICON_CLASS} aria-hidden="true" />
        {translate('设置')}
      </ContextMenuItem>
    </ContextMenuContent>
  )
}
