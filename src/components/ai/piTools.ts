import type { AgentTool } from '@earendil-works/pi-agent-core'
import { arr, int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import type { AiGroup } from '../../lib/aiOrganize'
import type { AiWebsiteAddition } from '../../lib/aiOrganizeSessions'
import { normalizeWebsiteUrl } from '../../lib/websiteIcon'
import { listIcons, validateGroups, type OrganizeSnapshot } from './organizePlan'

const listParameters = obj({ cursor: opt(int()), limit: opt(int()) })
const groupParameters = obj({
  groups: arr(
    obj({
      folder_name: str(),
      icon_keys: arr(str()),
      folder_size: opt(oneOf(['1x1', '1x2', '2x1', '2x2'])),
    })
  ),
  mode: opt(oneOf(['append', 'replace'])),
})
const websiteParameters = obj({
  url: str(),
  display_name: opt(str()),
  placement: opt(oneOf(['grid', 'folder', 'dock'])),
  folder_name: opt(str()),
})

function reply(details: object) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(details) }], details }
}

export function createPiTools(snapshot: OrganizeSnapshot) {
  let groups: AiGroup[] = []
  const websites: AiWebsiteAddition[] = []
  const list: AgentTool<typeof listParameters> = {
    name: 'icons_list',
    label: '读取图标',
    description:
      'Read launchpad icons, current folders and category hints. Pass nextCursor until null. Limit 1–200.',
    parameters: listParameters,
    async execute(_id, { cursor, limit }) {
      return reply(listIcons(snapshot, cursor, limit))
    },
  }
  const organize: AgentTool<typeof groupParameters> = {
    name: 'organize_icons',
    label: '生成布局草稿',
    description:
      'Draft folders using exact keys from icons_list, at least two per folder. Append batches by default or replace the entire draft. Unlisted icons are preserved. Does not apply changes.',
    parameters: groupParameters,
    async execute(_id, args) {
      const proposed = args.mode === 'replace' ? args.groups : [...groups, ...args.groups]
      groups = validateGroups(proposed, snapshot.icons)
      return reply({
        ok: true,
        folders: groups.length,
        assigned: groups.flatMap(group => group.icon_keys).length,
      })
    },
  }
  const website: AgentTool<typeof websiteParameters> = {
    name: 'add_website_icon',
    label: '添加网页草稿',
    description:
      'Propose a website shortcut only when requested. Use placement grid, dock, or folder with folder_name.',
    parameters: websiteParameters,
    async execute(_id, args) {
      const url = normalizeWebsiteUrl(args.url)
      if (!url || new URL(url).username || new URL(url).password) {
        throw new Error('Invalid website URL')
      }
      if (args.placement === 'folder' && !args.folder_name?.trim()) {
        throw new Error('Missing folder_name')
      }
      if (websites.some(item => item.url === url)) throw new Error('Duplicate website')
      if (websites.length >= 10) throw new Error('Too many websites')
      websites.push({
        url,
        display_name: args.display_name?.trim() || new URL(url).hostname,
        placement: args.placement ?? 'grid',
        folder_name: args.folder_name?.trim(),
      })
      return reply({ ok: true, url, draft: true })
    },
  }
  return {
    tools: [list, organize, website],
    result() {
      const used = new Set(groups.flatMap(group => group.icon_keys))
      const leftover = used.size
        ? snapshot.icons.map(icon => icon.key).filter(key => !used.has(key))
        : []
      return { groups, leftover, website_additions: websites }
    },
  }
}
