import { iconAuditCapability, iconAuditMessages } from '../resources/audit/index'
import { entryCoverage, entryMessages } from '../resources/entries/catalog'
import { categoryCoverage, categoryMessages } from '../resources/categories/index'
import { widgetCoverage, widgetMessages } from '../resources/widgets/operations'
import { libraryCoverage } from '../resources/library/model'
import { libraryMessages } from '../../layout-library/messages'
import { resourceEnglish } from './messages'

// W11 imports metadata only. These objects do not register executable writers.
export const resourceCoverage = [
  {
    key: iconAuditCapability.id,
    entry: 'IconManagerPanel / IconAuditResults',
    capabilities: [iconAuditCapability.id],
    desktopGoCli: [iconAuditCapability.id],
    authorization: { risk: 'L0', handling: 'read' },
    priority: 'P1',
    gap: null,
    tests: ['RES-01', 'AI-01', 'resourceFlow.js:scoped read-only audit'],
  },
  ...entryCoverage,
  ...categoryCoverage,
  ...widgetCoverage,
  ...libraryCoverage,
] as const
export const resourceMessages = {
  resourceEnglish,
  iconAuditMessages,
  entryMessages,
  categoryMessages,
  widgetMessages,
  libraryMessages,
}
