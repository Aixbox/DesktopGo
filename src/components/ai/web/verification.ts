import products from './products.json' with { type: 'json' }
import type { Candidate, Product } from './evidence'

/** Only the trusted local form may supply these fields. Never include in capability parameters. */
export interface PublicIdentity {
  name: string
  vendor: string
  host: string
}
export interface ManualReview extends PublicIdentity {
  expiresAt: number
}
export const reviewLifetime = 120_000

// Deliberately narrow: no punctuation, flags, paths, handles, opaque IDs, filenames or internal labels.
function publicLabel(value: string) {
  return (
    typeof value === 'string' &&
    value.length >= 2 &&
    value.length <= 40 &&
    /^[A-Za-z\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff]{0,19}(?: [A-Za-z0-9\u4e00-\u9fff]{1,20}){0,3}$/u.test(
      value
    ) &&
    !/\d{5}|private|internal|intranet|localhost|corpnet|password|secret|token|apikey|ignore|upload|execute|powershell|^(?:app|application|client|server|setup|update|launcher|main|admin|host|cmd|java|python|node|test|exe)$|用户|内部|项目|私人|私有|内网|文档|资料|密码|密钥|测试|保密|指令|上传|执行/i.test(
      value
    )
  )
}
export function reviewable(item: Candidate) {
  return (
    (item.visibility === 'public-app' ||
      (item.visibility === 'unverified' && item.application === true)) &&
    publicLabel(item.name) &&
    (!item.vendor || publicLabel(item.vendor))
  )
}
export function verifiedProduct(input: PublicIdentity): Product | undefined {
  const { name, vendor, host } = input
  if (
    !publicLabel(name) ||
    !publicLabel(vendor) ||
    typeof host !== 'string' ||
    !/^[a-z][a-z0-9]{2,39}\.(?:com|org|net|io|dev|app|ai|co|cn|de|fr|me|tech|software)$/.test(
      host
    ) ||
    products.some(p => p.name.toLowerCase() === name.toLowerCase())
  )
    return
  const domain = host.split('.')[0]
  if (
    !publicLabel(domain) ||
    ![name, vendor].some(v => v.replace(/ /g, '').toLowerCase() === domain)
  )
    return
  return { name, vendor, hosts: [host], manual: true }
}
