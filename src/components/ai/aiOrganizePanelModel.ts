import { translate } from '@/lib/i18n'
import { normalizeAiFolderSize, type AiGroup } from '@/lib/aiOrganize'
import { createAiOrganizeId } from '@/lib/aiOrganizeSessions'
import type { FolderSize } from '@/components/icon-grid/model'

export type AiOrganizePhase = 'idle' | 'loading' | 'preview' | 'applying'

const promptPresets = [
  {
    key: 'layout',
    title: '只美化排版',
    description: '保留分组，对齐图标和文件夹。',
    prompt:
      '只移动外层图标和文件夹，保留分组、名称、大小和固定栏。按实际网格把相关入口排在一起，沿组件或大文件夹的边缘对齐，成片留白。逐页复查，修正空洞和落单的图标，生成预览。',
  },
  {
    key: 'balanced',
    title: '按用途整理',
    description: '同类归组，相关入口排在一起。',
    prompt:
      '按用途给图标分组，合并同类文件夹，常用入口可直接打开。分组后重看网格，把文件夹和相关图标排成边缘对齐的区块。空间充足时在区块之间留白。逐页复查，收拢零散的尾行，生成预览。',
  },
  {
    key: 'work',
    title: '工作优先',
    description: '首屏按工作流程排列常用工具。',
    prompt:
      '首屏优先放工作入口，按工作流程让配套工具相邻，娱乐和游戏单独归组。分组后按实际网格对齐各行起点。逐页复查，减少同一任务来回翻页，生成预览。',
  },
  {
    key: 'compact',
    title: '精简分组',
    description: '合并零碎分类，减少翻页。',
    prompt:
      '按用途把图标归入少数大类，合并相近的小分组，难归类的图标保持独立。分组后重看网格，同尺寸文件夹尽量成排，独立图标就近对齐。复查空隙和尾页，能整组前移就少用一页，生成预览。',
  },
  {
    key: 'allFolders',
    title: '全部归入文件夹',
    description: '按分类收纳全部网格图标，保留固定栏。',
    prompt:
      '逐页读取图标库，按分类把网格中的所有图标归入文件夹，包括常用入口。保留固定栏（Dock）的图标、顺序和文件夹内容。沿用网格中的同类文件夹，缺少分类时参考名称和用途，单独成类的图标并入最相关的大类。按网格对齐文件夹，复查所有页面，补齐遗漏后生成预览。',
  },
  {
    key: 'refine',
    title: '调整当前方案',
    description: '保留手动调整，修正错位和分散的入口。',
    prompt:
      '以当前预览为准，保留我的手动调整。检查网格，纠正明显的归类错误，缩短过长的文件夹名。只微调受影响的区域，让同类入口靠拢、边缘对齐。对照原方案复查留白和尾行，生成新预览。',
  },
] as const

export function getPromptPresets(hasPreview = false) {
  return promptPresets
    .filter(preset => hasPreview || preset.key !== 'refine')
    .map(preset => ({
      key: preset.key,
      title: translate(preset.title),
      description: translate(preset.description),
      prompt: translate(preset.prompt),
    }))
}

export interface EditableAiGroup {
  id: string
  folderName: string
  iconKeys: string[]
  folderSize: FolderSize
}

export interface QueuedAiPrompt {
  id: string
  prompt: string
  label?: string
  command?: AiComposerCommand
}

export interface AiComposerCommand {
  kind: 'edit'
  snapshotId?: string
}

export interface AiAgentEvent {
  runId: string
  phase: string
  message: string
  detail?: string
  token?: string
  toolName?: string
  toolCallId?: string
  usage?: import('./agentContext').AgentUsage
  at: number
}

export const toEditableGroups = (aiGroups: AiGroup[]): EditableAiGroup[] =>
  aiGroups.map((group, index) => ({
    id: `ai-group-${index}-${createAiOrganizeId('edit')}`,
    folderName: group.folder_name,
    iconKeys: group.icon_keys,
    folderSize: normalizeAiFolderSize(group.folder_size, group.icon_keys.length),
  }))

export const toAiGroups = (editableGroups: EditableAiGroup[]): AiGroup[] =>
  editableGroups.map(group => ({
    folder_name: group.folderName,
    icon_keys: group.iconKeys,
    folder_size: group.folderSize,
  }))

export const summarizeGroups = (aiGroups: AiGroup[]) => {
  if (aiGroups.length === 0) return translate('没有生成可用分组。')
  return aiGroups
    .slice(0, 8)
    .map(group => `${group.folder_name}(${group.icon_keys.length})`)
    .join('，')
}

export const formatSessionTime = (value: number) =>
  new Intl.DateTimeFormat(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))

/** 毫秒时长格式化：不足 1 分钟显示 "8s"，超过显示 "2m 5s"。 */
export const formatAiDuration = (ms: number) => {
  const totalSeconds = Math.max(1, Math.round(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${totalSeconds}s`
}

export const isNearScrollBottom = (element: HTMLElement, threshold = 48) =>
  element.scrollHeight - element.scrollTop - element.clientHeight <= threshold

export const getComposerCommandLabel = () => translate('修改布局')

export const getEditPrompt = () => translate('基于此版网格微调排版，保留手动调整，复查对齐和留白。')
