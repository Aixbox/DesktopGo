import {
  checkScope,
  type OperationContext,
  type Answer,
  type Clarification,
} from '../contracts/index'
import { reviewable } from '../web/verification'
import { identify } from '../web/evidence'
import type { Category, Candidate } from '../web/index'
import type { Inventory } from './scope'

export function classificationCommand(
  paged: boolean,
  { category, itemIds }: { category: Category; itemIds: string[] }
) {
  return paged
    ? { id: 'folder.create', args: { name: category.name, itemIds } }
    : {
        id: 'group.plan',
        args: {
          source: 'list',
          groups: [
            category.destinationId
              ? { targetId: category.destinationId, itemIds }
              : { name: category.name, itemIds },
          ],
        },
      }
}
export async function confirmWebCandidates(
  inventory: Inventory,
  context: OperationContext,
  english: boolean,
  enabled: boolean,
  signal: AbortSignal,
  ask: (q: Clarification, s: AbortSignal, local: boolean) => Promise<Answer>
) {
  const { items, options } = webCandidates(inventory, context)
  if (options.length && enabled) {
    const response = await ask(
      {
        taskId: context.taskId,
        questionId: crypto.randomUUID(),
        prompt: english
          ? 'Verify public applications (not search approval)'
          : '核实公开软件身份（不代表允许查询）',
        candidateIds: options.map(o => o.id),
        options,
        multiple: true,
        allowSkip: true,
        allowText: false,
      },
      signal,
      true
    )
    for (const item of items)
      if (options.some(o => o.id === item.objectId)) {
        if (response.kind === 'select' && response.optionIds.includes(item.objectId))
          item.visibility = 'public-app'
        else item.skip = true
      }
  }
  return items
}
export function webCandidates(inventory: Inventory, context: OperationContext) {
  const items: Candidate[] = inventory.icons.flatMap(i => {
    if (
      !checkScope(context.scope, 'web.lookup', [i.id]).ok ||
      i.launch_arguments ||
      !(
        i.item_type === 'executable' ||
        (i.item_type === 'shortcut' && /\.exe$/i.test(i.target_path))
      )
    )
      return []
    const candidate: Candidate = {
      objectId: i.id,
      name: i.name,
      visibility: 'unverified',
      application: true,
    }
    return reviewable(candidate) ? [candidate] : []
  })
  const options = items.flatMap(item => {
    const product = identify({ ...item, visibility: 'public-app' })
    return product
      ? [
          {
            id: item.objectId,
            label: `${item.name} · ${product.vendor} · ${product.hosts[0]} (${item.objectId})`,
          },
        ]
      : []
  })
  return { items, options }
}
