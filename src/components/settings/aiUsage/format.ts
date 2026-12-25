import type { UsageRange, UsageReminder } from '../../../lib/aiUsage'
import type { Label, Text } from './messages'

export const dimensions = {
  provider: '服务商',
  model: '模型',
  taskType: '任务类型',
  session: '会话',
} as const
const names = new Map<string, Label>([
  ['connection', '模型连接测试'],
  ['connection-test', '检索连接测试'],
  ['chat', '对话'],
  ['organize', '整理'],
])
export function displayKey(by: string, key: string | null, t: Text) {
  if (!key || key === 'unknown') return t('未知')
  if (by === 'session') return `#${key.slice(3, 15)}`
  const label = by === 'taskType' && names.get(key)
  return label ? t(label) : key
}
export function reminderMessage(alert: UsageReminder, t: Text) {
  return `${t('已达到月度提醒阈值')}: ${alert.actual} / ${alert.limit} ${alert.currency ?? 'Token'}${alert.partial ? ` · ${t('仅含已知部分')}` : ''}`
}
export function rangeLabel(range: UsageRange, t: Text) {
  return range.from || range.to ? `${range.from || '…'} – ${range.to || '…'}` : t('全部时间')
}
