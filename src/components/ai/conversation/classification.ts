import {
  loadBuiltinIconCategories,
  loadCategorySnapshot,
  type AiIconCategoryEntry,
  type CategorySnapshot,
} from '../../../lib/aiIconCategories'
import { checkScope, type OperationContext } from '../contracts/index'
import { publicValue } from '../runtime/privacy'
import { categoryKey } from '../draftFolders'
import { publicLabel } from '../groups/index'
import type { Category } from '../web/evidence'
import type { Inventory } from './scope'

const fallback = ['开发工具', '游戏', '设计工具', '影音', '办公', '安全工具']
const safe = (text: string, ctx: OperationContext) =>
  !!text.trim() &&
  text.length <= 24 &&
  text === publicLabel(text) &&
  publicValue(text, ctx.scope.protectedIds)
export function classifications(
  inventory: Inventory,
  ctx: OperationContext,
  user: CategorySnapshot,
  builtins: AiIconCategoryEntry[]
) {
  const categories: Category[] = [],
    classification: { id: string; purpose: string; category: string }[] = []
  const allowed = (id: string) => checkScope(ctx.scope, 'assistant.selection', [id]).ok
  for (const group of inventory.layout?.scrollGroups ?? [])
    if (allowed(group.id) && safe(group.name, ctx))
      categories.push({ id: group.id, name: group.name, destinationId: group.id })
  const add = (name: string) => {
    if (safe(name, ctx) && !categories.some(c => categoryKey(c.name) === categoryKey(name)))
      categories.push({ id: `label-${categories.length}`, name, destinationId: null })
  }
  const deleted = new Set(user.deletedBuiltinNames.map(categoryKey))
  for (const icon of inventory.icons) {
    if (!icon.name || !allowed(icon.id) || icon.hiddenEntry || icon.item_type === 'special')
      continue
    const name = categoryKey(icon.name),
      matches = (row: AiIconCategoryEntry) => categoryKey(row.name) === name
    const personal = user.entries.slice().reverse().find(matches)
    const known = personal
      ? [personal]
      : deleted.has(name) || icon.item_type !== 'executable'
        ? []
        : builtins.filter(matches)
    if (new Set(known.map(e => categoryKey(e.category))).size !== 1) continue
    const category = known[0].category.trim()
    if (!safe(category, ctx)) continue
    classification.push({ id: icon.id, purpose: category, category })
    add(category)
  }
  for (const name of [...user.labels, ...fallback]) add(name)
  return { categories, classification, revision: user.revision }
}
export async function readClassification(inventory: Inventory, ctx: OperationContext) {
  const [user, builtins] = await Promise.all([loadCategorySnapshot(), loadBuiltinIconCategories()])
  return classifications(inventory, ctx, user, builtins)
}
export type LocalClassification = ReturnType<typeof classifications>
