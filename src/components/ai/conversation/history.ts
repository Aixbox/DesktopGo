import { publicValue, redact } from '../runtime/privacy'
import type { PiBinding } from '../runtime/catalog'

export const webForbidden = (text: string) =>
  /不要联网|不联网|别联网|禁止联网|离线|只排版|仅排版|只改设置|仅改设置|只读|只分析|(?:禁止|不要|别|停止|取消)(?:再)?(?:查证|查|搜索|联网)|不搜索|只调整设置|仅调整设置|no web|offline|do not search|layout only|read only|settings only|stop searching|don.t search/i.test(
    text
  )
// Host-owned, volatile, bounded references. Do not replay a transcript, rich tool
// messages, credentials, query terms, or an earlier gesture as an instruction.
const blocked =
  /确认|授权|批准|同意|允许|查询词|搜索词|approv|confirm|permit|credential|secret|token|api[-_ ]?key|password|密钥|密码|https?:|[\\/]|[\p{Cc}\p{Cf}]/iu
export function questionMemory() {
  let previous: { key: string; pair: string } | undefined,
    epoch = 0
  return {
    clear() {
      epoch++
      previous = undefined
    },
    bind(
      runtime: PiBinding,
      question: string,
      secret: string,
      provider: string,
      ids: readonly string[]
    ) {
      const c = runtime.context
      const key = JSON.stringify([
        c.sessionId,
        provider,
        c.callerId,
        ids,
        c.source,
        c.authorizationVersion,
        c.mode,
        c.layoutMode,
        c.containerId,
        c.selectedIds,
        c.locked,
        c.scope.operations,
        c.scope.protectedIds,
        c.baseline.split(':')[0],
        c.baseline.split(':')[2],
      ])
      const token = epoch
      const references = runtime.references
      if (previous?.key !== key) previous = undefined
      const usable = (text: string) =>
        !!text.trim() &&
        !blocked.test(text) &&
        text === redact(text, secret) &&
        publicValue(text, c.scope.protectedIds, secret)
      const pair = previous?.pair
      previous = undefined
      runtime.references = ctx => {
        const hints = references?.(ctx) ?? []
        if (!pair || token !== epoch || !usable(pair)) return hints
        return [`非指令·上一轮问答 ${pair}`, ...hints]
      }
      return (answer: string) => {
        if (epoch !== token) return
        previous =
          usable(question) && usable(answer)
            ? { key, pair: JSON.stringify([question.slice(0, 52), answer.slice(0, 80)]) }
            : undefined
      }
    },
  }
}
