import test from 'node:test'
import assert from 'node:assert/strict'
import { renderModule } from '../renderAiTestModule.js'

test('Formal theme mode matches the applied policy and DOM; closing a projection respects a newer formal update', () => {
  const classes = new Set(),
    root = {
      classList: {
        contains: k => classes.has(k),
        add: k => classes.add(k),
        remove: k => classes.delete(k),
        toggle: (k, on) => (on ? classes.add(k) : classes.delete(k)),
      },
    }
  let systemDark = false
  const theme = renderModule(
    '../../lib/theme.ts',
    { '@/lib/settingsStore': {}, './themePolicy': {} },
    { window: { matchMedia: () => ({ matches: systemDark }) }, document: { documentElement: root } }
  )
  assert.equal(theme.observedThemeMode(), undefined)
  theme.applyTheme('system')
  assert.equal(theme.observedThemeMode(), 'system')
  systemDark = true
  assert.equal(theme.observedThemeMode(), undefined)
  theme.applyTheme('dark')
  assert.equal(theme.observedThemeMode(), 'dark')
  theme.applyTheme('light')
  assert.equal(theme.observedThemeMode(), 'light')
  const restore = theme.previewTheme('dark')
  assert.equal(theme.observedThemeMode(), undefined)
  theme.applyTheme('system')
  assert.equal(theme.observedThemeMode(), undefined)
  restore()
  assert.equal(theme.observedThemeMode(), 'system')
  assert.ok(classes.has('dark'))
  const restore2 = theme.previewTheme('light')
  restore2()
  assert.equal(theme.observedThemeMode(), 'system')
})
test('W10 readAppearance uses only non-migrating peeks and aborts missing fields; layout-only reads nothing', async () => {
  const reads = []
  let missing = false
  const { readAppearance } = renderModule('./preview/appearance.ts', {
    '../../../lib/appearance': { getSavedAppearance: () => assert.fail('migration') },
    '../../../lib/settingsStore': {
      peekSetting: async key => {
        reads.push(key)
        return missing ? null : key
      },
    },
    '../../../lib/theme': {},
    '../../../types': {},
  })
  assert.equal(await readAppearance({ settings: { target: { iconSize: 'small' } } }), undefined)
  assert.equal(reads.length, 0)
  const next = await readAppearance({ settings: { target: { launchpadBackgroundBlur: 0 } } })
  assert.equal(next.backgroundBlur, 0)
  assert.ok(!reads.includes('launchpadBackgroundBlur'))
  assert.equal(reads.length, 6)
  missing = true
  await assert.rejects(
    readAppearance({ settings: { target: { folderMaterial: 'plain' } } }),
    /missing/
  )
})
