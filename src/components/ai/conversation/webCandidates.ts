import { checkScope, type OperationContext } from '../contracts/index'
import { reviewable } from '../web/verification'
import { identify } from '../web/evidence'
import type { Candidate } from '../web/index'
import type { Inventory } from './scope'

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
