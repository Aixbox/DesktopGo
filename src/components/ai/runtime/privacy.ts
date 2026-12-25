import type { Message } from '@earendil-works/pi-ai'
import type { OrganizeSnapshot } from '../organizePlan'

const sensitive =
  /(?:api[-_ ]?key|password|secret|access[-_ ]?token|authorization|密码|密钥)\s*[:=]\s*[^\s,;]+|Bearer\s+\S+|sk-[\w-]{6,}|(?:\b[a-z]:[\\/]|\\\\|\/(?:users|home|private|var|etc)\/)\S+|https?:\/\/[^\s?]+\?\S+/gi
const privateField =
  /(?:password|secret|credential|apiKey|authorization|token|hidden|backup|body|contentRaw|path|arguments|rawLog|target_leaf|privateKey)/i
export function redact(text: string, secret?: string) {
  const safe = secret && secret.length >= 4 ? text.split(secret).join('[redacted]') : text
  return safe.replace(sensitive, '[redacted]')
}

/** Reject whole invalid responses, never salvage a privileged result as a success. */
export function publicValue(
  value: unknown,
  protectedIds: readonly string[],
  secret?: string
): boolean {
  if (typeof value === 'string')
    return (
      value === redact(value, secret) &&
      !protectedIds.some(id => id && (id === value || (id.length >= 5 && value.includes(id))))
    )
  if (Array.isArray(value)) return value.every(v => publicValue(v, protectedIds, secret))
  if (value && typeof value === 'object')
    return Object.entries(value).every(
      ([key, v]) =>
        !privateField.test(key) &&
        publicValue(key, protectedIds, secret) &&
        publicValue(v, protectedIds, secret)
    )
  return (
    value == null ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
}

// The legacy editor can move other icons as a side effect. Never edit a filtered
// partial copy and subsequently pass it to a whole-layout checkpoint.
export function snapshotIds(snapshot: OrganizeSnapshot) {
  const ids = new Set(snapshot.icons.map(i => i.key))
  for (const item of snapshot.layout?.items ?? []) {
    if (item.type === 'folder') {
      ids.add(`folder:${item.id}`)
      item.children.forEach(id => ids.add(id))
    } else if (item.type === 'icon') ids.add(item.key)
    else ids.add(`widget:${item.id}`)
  }
  for (const group of snapshot.layout?.scrollGroups ?? []) ids.add(group.id)
  return [...ids]
}
export function assertPublicSnapshot(snapshot: OrganizeSnapshot) {
  const hidden = (item: object) =>
    ['hidden', 'isHidden', 'protected', 'private'].some(key => Boolean(Reflect.get(item, key)))
  if (
    snapshot.icons.some(hidden) ||
    snapshot.layout?.items.some(hidden) ||
    snapshot.layout?.scrollGroups?.some(hidden)
  )
    throw new Error('protected')
}

export function safeError(text: string) {
  return (
    /^(Duplicate icon|Unknown icon|Invalid cursor or limit|Invalid website URL|Duplicate website|Keep the Dock intact|The Dock is disabled|denied|invalid|expired|conflict|protected|cancelled|budget|unavailable|failed|missing|unsupported-version|confirmation-required)\b/.exec(
      text
    )?.[1] ?? 'invalid'
  )
}

export function cleanMessages(
  messages: Message[],
  secret: string,
  known: (name: string) => boolean,
  canReplay: (id: string) => boolean,
  protectedIds: readonly string[]
) {
  return messages.map(m => {
    if (m.role === 'system')
      return {
        ...m,
        content:
          typeof m.content === 'string'
            ? redact(m.content, secret)
            : m.content.map(part => ({ ...part, text: redact(part.text, secret) })),
      }
    if (m.role === 'toolResult' && !m.isError) {
      const safe =
        known(m.toolName) &&
        canReplay(m.toolCallId) &&
        m.content.every(part => {
          if (part.type !== 'text') return false
          try {
            return publicValue(JSON.parse(part.text), protectedIds, secret)
          } catch {
            return publicValue(part.text, protectedIds, secret)
          }
        })
      return {
        ...m,
        details: undefined,
        content: safe ? m.content : [{ type: 'text' as const, text: 'protected' }],
      }
    }
    if (m.role === 'toolResult' && m.isError)
      return {
        ...m,
        details: undefined,
        toolName: known(m.toolName) ? m.toolName : 'unknown',
        content: m.content.map(part =>
          part.type === 'text'
            ? { ...part, text: part.text.startsWith('相同') ? part.text : safeError(part.text) }
            : part
        ),
      }
    if (m.role === 'assistant')
      return {
        ...m,
        content: m.content.map(part => {
          if (part.type === 'toolCall')
            return {
              ...part,
              name: known(part.name) ? part.name : 'unknown',
              arguments:
                known(part.name) &&
                canReplay(part.id) &&
                publicValue(part.arguments, protectedIds, secret)
                  ? part.arguments
                  : {},
            }
          if (part.type === 'text') return { ...part, text: redact(part.text, secret) }
          return part
        }),
      }
    if (m.role === 'user')
      return {
        ...m,
        content:
          typeof m.content === 'string'
            ? redact(m.content, secret)
            : m.content.map(part =>
                part.type === 'text' ? { ...part, text: redact(part.text, secret) } : part
              ),
      }
    return m
  })
}
