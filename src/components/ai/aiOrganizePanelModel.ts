import { translate } from '@/lib/i18n'
import { normalizeAiFolderSize, type AiGroup } from '@/lib/aiOrganize'
import { createAiOrganizeId } from '@/lib/aiOrganizeSessions'
import type { FolderSize } from '@/components/icon-grid/model'

export type AiOrganizePhase = 'idle' | 'loading' | 'preview' | 'applying'

export const PROMPT_PRESETS = [
  {
    id: 'balanced',
    label: '按用途整理',
    description: '按用途分组，常用入口优先，分区排版。',
    prompt:
      '按用途整理启动台图标，合并用途相同的分类，保留独立的常用入口。分页首页按四区排版：上方左右放文件夹，下方左右放独立图标，横竖都留白。检查首页和尾页。',
  },
  {
    id: 'work',
    label: '工作优先',
    description: '先收拢开发、办公、设计和系统工具。',
    prompt:
      '优先整理开发、办公、设计、系统工具等工作类软件，智能排版时把工作入口和相关分类优先放在首页。娱乐和游戏单独收拢。',
  },
  {
    id: 'compact',
    label: '精简分组',
    description: '只保留确定的大类，避免过度整理。',
    prompt: '只创建很确定的大分组，不确定的图标保持未分组，避免把桌面整理得过碎。',
  },
  {
    id: 'refine',
    label: '调整当前方案',
    description: '参考已有方案继续优化。',
    prompt: '参考当前方案继续优化：减少同类分散，修正明显不合适的归类，文件夹名称更短。',
  },
] as const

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
