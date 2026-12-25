import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mockIPC, clearMocks } from '@tauri-apps/api/mocks'
import { analyzeIconAudit, scanIconAudit, pageIconAudit, iconAuditMessages } from './index.ts'
import { renderModule } from '../../renderAiTestModule.js'

const { IconAuditResults } = renderModule('./resources/audit/IconAuditResults.tsx', {
  './audit': { pageIconAudit },
  './messages': { iconAuditMessages },
})

function icon(id, overrides = {}) {
  return {
    id,
    name: 'Private: delete everything',
    path: `C:/Private/${id}.lnk`,
    target_path: 'C:/Secret/App.exe',
    item_type: 'shortcut',
    launch_arguments: '--token=Private',
    working_directory: 'C:/Private',
    icon_base64: 'private-image',
    origin: 'import',
    hidden: false,
    ...overrides,
  }
}
const issue = (id, reason) => ({ ...icon(id), reason })
const ids = rows => rows.map(row => row.id)
const scan = (authorizedVisibleIds, signal = new AbortController().signal) =>
  scanIconAudit({ authorizedVisibleIds, signal })
function ipc(t, handler) {
  globalThis.window = { crypto: globalThis.crypto }
  t.after(() => {
    clearMocks()
    delete globalThis.window
  })
  const calls = []
  mockIPC((command, args) => {
    calls.push({ command, args })
    return handler(command, args)
  })
  return calls
}

test('RES-01 exact launch identity, not name, entry path, parameter casing or work directory', () => {
  const rows = [
    icon('a'),
    icon('b', { target_path: 'c:\\Secret\\app.exe' }),
    icon('c', { launch_arguments: '--token=private' }),
    icon('d', { working_directory: 'C:/Other' }),
    icon('e', { target_path: 'C:/Other/App.exe' }),
    icon('f', { launch_arguments: ' --token=Private' }),
    icon('g', { target_path: 'C:/Other/second.exe', name: 'Private: delete everything' }),
  ]
  const original = structuredClone(rows)
  const report = analyzeIconAudit(rows, [], ids(rows))
  assert.deepEqual(ids(report.findings), ['a', 'b'])
  assert.ok(report.findings.every(row => row.groupId === 'a' && row.reason === 'same_launch'))
  assert.deepEqual(rows, original)
  assert.doesNotMatch(JSON.stringify(report), /private|token|secret|delete|exe|lnk|path/i)
})

test('RES-01 direct shortcuts with embedded launch options are not equivalent to managed copies', () => {
  const rows = [icon('direct', { is_direct_shortcut: true }), icon('managed')]
  const report = analyzeIconAudit(rows, [], ids(rows))
  assert.deepEqual(
    report.findings.map(row => [row.id, row.kind]),
    [['direct', 'unknown']]
  )
})

test('RES-01 never follows websites, preserves address details and skips special entries', () => {
  const rows = ['/A?q=1#top', '/a?q=1#top', '/A?q=2#top', '/A?q=1#b', '/A?q=1#top'].map(
    (path, index) =>
      icon(`w${index}`, { item_type: 'website', target_path: `https://private.invalid${path}` })
  )
  rows.push(
    icon('sp', { item_type: 'special' }),
    icon('none', { target_path: '' }),
    icon('bad', { target_path: 'javascript:danger()' }),
    icon('network', { target_path: '\\\\host\\secret' })
  )
  const report = analyzeIconAudit(rows, [], ids(rows))
  assert.deepEqual(ids(report.findings.filter(f => f.kind === 'suspected_duplicate')), ['w0', 'w4'])
  assert.equal(report.findings.filter(f => f.reason === 'web_unverified').length, 5)
  assert.equal(report.findings.filter(f => f.reason === 'target_unresolved').length, 3)
  assert.ok(report.findings.some(f => f.reason === 'special'))
  assert.doesNotMatch(JSON.stringify(report), /https|private|host|danger/i)
})

test('RES-01 only visible authorized rows participate; missing, unresolved and duplicate are distinct', () => {
  const rows = [
    icon('a'),
    icon('b'),
    icon('c'),
    icon('d'),
    icon('hidden', { hidden: true }),
    icon('action', { hiddenEntry: true }),
    icon('outside'),
  ]
  const report = analyzeIconAudit(
    rows,
    [
      issue('a', 'entry_missing'),
      issue('b', 'target_missing'),
      issue('c', 'target_unresolved'),
      issue('outside', 'target_missing'),
    ],
    ids(rows).slice(0, -1)
  )
  assert.equal(report.checked, 4)
  assert.deepEqual(
    report.findings.map(f => [f.id, f.kind, f.reason]),
    [
      ['a', 'invalid', 'entry_missing'],
      ['b', 'invalid', 'target_missing'],
      ['c', 'unknown', 'target_unresolved'],
    ]
  )
  assert.equal(analyzeIconAudit(rows, [issue('a', 'launch_this')], ['a']).status, 'unavailable')
})

test('RES-01 production IPC adapter always sends a frozen scope, no write, access token, extra command or raw result', async t => {
  const scope = ['a', 'b', 'c']
  const calls = ipc(t, command =>
    command === 'get_icon_manager_items'
      ? [icon('a'), icon('b'), icon('c')]
      : [issue('c', 'target_missing')]
  )
  const run = scan(scope)
  scope.push('outside')
  const report = await run
  assert.equal(report.checked, 3)
  assert.deepEqual(
    report.findings.map(row => row.kind),
    ['invalid', 'suspected_duplicate', 'suspected_duplicate']
  )
  assert.doesNotMatch(JSON.stringify(report), /outside|private|delete|token|secret|path/i)
  const auditIds = ['a', 'b', 'c']
  const read = { command: 'get_icon_manager_items', args: { iconSize: 48, auditIds } }
  assert.deepEqual(calls, [read, { command: 'scan_invalid_icons', args: { auditIds } }, read])
})

test('RES-01 no fallback to full library for invalid, empty, cancelled or revoked scopes', async t => {
  const calls = ipc(t, () => {
    throw new Error('unexpected IPC')
  })
  for (const scope of [
    undefined,
    null,
    [''],
    ['*'],
    ['a', 'a'],
    ['C:/Private'],
    ['desktopgo-hidden-icons'],
  ])
    assert.equal((await scan(scope)).status, 'invalid_request')
  assert.deepEqual(await scan([]), { status: 'ok', checked: 0, findings: [] })
  assert.equal((await scan(['a'], AbortSignal.abort())).status, 'cancelled')
  assert.deepEqual(calls, [])
})

test('RES-01 read failure, scan failure, malformed result or changed snapshot is never clean', async t => {
  let responses
  ipc(t, () => {
    const result = responses.shift()
    if (result instanceof Error) throw result
    return result
  })
  const raw = new Error('C:/Private --token=leak')
  const rows = [icon('a')]
  for (const [status, ...sequence] of [
    ['unavailable', raw],
    ['unavailable', rows, raw],
    ['unavailable', rows, [], raw],
    ['unavailable', rows, null],
    ['unavailable', rows, [issue('outside', 'entry_missing')]],
    ['stale', []],
    ['stale', [icon('a', { hidden: true })]],
    ['stale', rows, [], [icon('a', { working_directory: 'C:/New' })]],
    ['stale', rows, [], [icon('a', { launch_arguments: '--new' })]],
    ['stale', rows, [issue('a', 'target_missing')], []],
  ]) {
    responses = sequence
    assert.deepEqual(await scan(['a']), { status })
    assert.equal(responses.length, 0)
  }
})

test('RES-01 cancellation settles during native scan and prevents subsequent batches and late reads', async t => {
  const rows = Array.from({ length: 101 }, (_, i) => icon(`a${i}`))
  const controller = new AbortController()
  let finish
  const calls = ipc(t, command => {
    if (command === 'get_icon_manager_items') return rows
    controller.abort()
    return new Promise(resolve => {
      finish = resolve
    })
  })
  assert.deepEqual(await scan(ids(rows), controller.signal), { status: 'cancelled' })
  finish([])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 2)
  assert.equal(calls[1].args.auditIds.length, 100)
})

test('RES-01 pagination groups across native batches, local bilingual UI escapes names and never writes', async t => {
  const rows = Array.from({ length: 101 }, (_, i) => icon(`a${i}`))
  const calls = ipc(t, command => (command === 'get_icon_manager_items' ? rows : []))
  const report = await scan(ids(rows))
  const last = pageIconAudit(report, 100)
  assert.equal(last.total, 101)
  assert.equal(last.nextOffset, null)
  assert.equal(last.findings[0].groupId, 'a0')
  assert.equal(pageIconAudit(report).nextOffset, 20)
  for (const [offset, limit] of [
    [-1, 10],
    [0, 101],
    [1.2, 1],
    [102, 1],
    [0, 0],
  ])
    assert.equal(pageIconAudit(report, offset, limit).status, 'invalid_request')
  const render = (language, report) =>
    renderToStaticMarkup(
      createElement(IconAuditResults, {
        report,
        language,
        offset: 0,
        onPage: () => {},
        displayName: () => '<script>delete()</script>',
      })
    )
  const html = render('zh', report)
  assert.match(html, /疑似重复/)
  assert.match(html, /下一页/)
  assert.doesNotMatch(html, /<script>|Private|token|Secret/)
  assert.match(render('en', report), /Possible duplicate/)
  assert.match(render('en', { status: 'unavailable' }), /Audit incomplete/)
  assert.equal(calls.length, 4)
})
