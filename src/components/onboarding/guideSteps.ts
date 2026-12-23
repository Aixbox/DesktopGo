import type { Dispatch, SetStateAction } from 'react'
import type { OnboardingPreferences } from '@/lib/onboarding'

export interface PreferencesProps {
  draft: OnboardingPreferences
  setDraft: Dispatch<SetStateAction<OnboardingPreferences>>
}

export const guideSteps = [
  {
    id: 'appearance',
    label: '外观',
    title: '选择外观预设',
    introduction: '选择一套喜欢的配色和壁纸，预览启动台的实际效果。',
  },
  {
    id: 'layout',
    label: '布局',
    title: '设置你的启动台',
    introduction: '选择分页网格或侧栏分组，再调整图标大小和常用入口。',
  },
  {
    id: 'icons',
    label: '图标',
    title: '拖入图标时，文件放在哪？',
    introduction:
      '默认只添加快捷入口，源文件留在原位。开启移动后，确认导入会将源文件移到下方目录。',
  },
  {
    id: 'shortcuts',
    label: '快捷键',
    title: '随时呼出启动台',
    introduction: '录制或手动输入组合键，再选择打开启动台时先看图标还是直接搜索。',
  },
  {
    id: 'search',
    label: '搜索',
    title: '随时搜索应用和文件',
    introduction: '为独立搜索框设置快捷键，不用先打开启动台就能搜索。',
  },
  {
    id: 'ai',
    label: 'AI 整理',
    title: '让 AI 帮你整理图标',
    introduction:
      '右键点击启动台空白处，选择「AI 整理」。让助手按用途归类图标，在预览里微调，满意后点击「应用布局」。',
  },
  {
    id: 'import',
    label: '导入',
    title: '添加常用应用',
    introduction: '点击「保存并选择应用」打开快捷导入，勾选要添加的应用后一起导入。',
  },
] as const

export type GuideStep = (typeof guideSteps)[number]
