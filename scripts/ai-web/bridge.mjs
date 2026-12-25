import { createInterface } from 'node:readline'
import { writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

// One invocation in a fresh, permission-restricted directory. No real credential in this process.
async function run() {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major !== 22 || minor < 19 || !process.permission) throw Error()
  process.env.PI_CODING_AGENT_DIR = process.cwd()
  process.env.EXA_API_KEY = 'desktopgo-transport-placeholder'
  writeFileSync(
    'web-search.json',
    JSON.stringify({
      retrievalOnly: true,
      provider: 'exa',
      webSearch: { allowedProviders: ['exa'] },
    }),
    { flag: 'wx' }
  )
  const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const read = async () => JSON.parse((await input.next()).value)
  const { query, numResults } = await read()
  if (
    !Number.isInteger(numResults) ||
    numResults < 1 ||
    numResults > 10 ||
    typeof query !== 'string' ||
    query.length > 100
  )
    throw Error()
  let called = false
  globalThis.fetch = async (url, options) => {
    const expected = { query, type: 'auto', numResults, contents: { highlights: true } }
    if (
      called ||
      String(url) !== 'https://api.exa.ai/search' ||
      options.method !== 'POST' ||
      !isDeepStrictEqual(JSON.parse(options.body), expected)
    )
      throw Error()
    called = true
    process.stdout.write(JSON.stringify(expected) + '\n')
    const response = await read()
    return Response.json(response)
  }
  const { default: extension } = await import('./package/dist/index.js')
  const noop = () => {}
  let tool
  extension({
    registerTool(t) {
      if (t.name === 'web_search') tool = t
    },
    on: noop,
    registerShortcut: noop,
    registerCommand: noop,
    appendEntry: noop,
  })
  if (
    !tool?.description.includes('retrieval-only') &&
    !tool?.description.includes('Retrieval-only')
  )
    throw Error('policy')
  const result = await tool.execute(
    'lookup',
    { query, provider: 'exa', numResults, includeContent: false },
    AbortSignal.timeout(30000),
    noop,
    { hasUI: false, sessionManager: { getBranch: () => [] }, modelRegistry: { getAll: () => [] } }
  )
  if (!called || result.isError) throw Error('lookup')
  process.stdout.write('done\n', () => process.exit(0))
}
run().catch(() => process.exit(1))
