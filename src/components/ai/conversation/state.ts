import type { ReactNode } from 'react'
import type { ChangePlan, Clarification, ExecutionRequest } from '../contracts'
import type { Observations } from '../effects'
import type { WebTask, Category } from '../web'
import type { Choice, Selection, Inventory, candidates } from './scope'
import type { ResourcePanel, Services } from './resources'
import type { ProductTask } from '../product/task'

export type WebPanel = { task: WebTask; request: ExecutionRequest; categories: Category[] }
export type State = {
  selection: Selection
  pending?: Choice
  options?: ReturnType<typeof candidates>
  optionsMode?: Inventory['mode']
  plan?: ChangePlan | null
  history: ChangePlan[]
  review?: 'submit' | 'undo'
  question?: Clarification
  web?: WebPanel
  destinations?: ReturnType<typeof candidates>
  adopted?: { category: Category; itemIds: string[] }[]
  lookupOnly?: boolean
  webConsumed?: boolean
  busy: boolean
  error?: string
  active?: boolean
  protection?: number
  shown?: boolean
  extra?: ReactNode
  resources?: ResourcePanel
  services?: Services
  product?: ProductTask
  manual?: number
  noChange?: boolean
  progress?: string
  shortcuts?: Observations
}
