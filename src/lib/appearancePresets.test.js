import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as policy from './appearancePolicy.ts'
import * as presets from './appearancePresets.ts'
import { BUILTIN_WALLPAPERS } from './builtinWallpapers.ts'

const { BUILTIN_APPEARANCE_PRESETS, isAppearanceProfile, matchesAppearance } = presets
const [light, dark, orchard, coast, campfire] = BUILTIN_APPEARANCE_PRESETS.map(item => item.profile)
const initial = {
  ...light,
  themeMode: 'system',
  accentColor: '#de7390',
  backgroundImage: 'data:image/webp;base64,Y3JvcA==',
  backgroundSource: 'custom',
  backgroundOverlay: 15,
  backgroundBlur: 37,
  folderMaterial: 'coloros',
}
const originalImage = 'data:image/png;base64,b3JpZ2luYWw='

test('presets pair both unillustrated modes and three local wallpapers with readable controls', () => {
  assert.deepEqual([light.themeMode, dark.themeMode], ['light', 'dark'])
  assert.equal(coast.folderMaterial, 'glass')
  assert.equal(campfire.folderMaterial, 'glass')
  for (const profile of [light, dark]) {
    assert.equal(profile.backgroundImage, '')
    assert.equal(profile.backgroundSource, '')
    assert.equal(profile.backgroundOverlay, 0)
    assert.equal(profile.backgroundBlur, 0)
  }
  for (const profile of [orchard, coast, campfire]) {
    const item = BUILTIN_WALLPAPERS.find(item => item.src === profile.backgroundImage)
    assert.equal(profile.backgroundSource, `builtin:${item.id}`)
    assert.ok(profile.backgroundOverlay > 0 && profile.backgroundBlur > 0)
  }
  for (const { profile } of BUILTIN_APPEARANCE_PRESETS) {
    assert.ok(isAppearanceProfile(profile))
    assert.equal(
      policy.FOREGROUND_TONE_COLOR[profile.selectedForegroundTone],
      policy.getAccentForegroundColor(profile.accentColor)
    )
  }
})

test('manual tweaks clear the preset match and invalid snapshots cannot become active', () => {
  assert.ok(matchesAppearance(initial, { ...initial }))
  for (const key of Object.keys(initial)) {
    assert.equal(matchesAppearance(initial, { ...initial, [key]: null }), false, key)
    assert.equal(isAppearanceProfile({ ...initial, [key]: null }), false, key)
  }
  assert.equal(isAppearanceProfile({ ...initial, backgroundImage: 'https://example.com' }), false)
  assert.equal(isAppearanceProfile({ ...initial, backgroundBlur: 101 }), false)
})

const source = readFileSync(new URL('./appearancePresetStore.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function makeStorage() {
  const values = new Map([
    ['themeMode', initial.themeMode],
    ['themeAccentColor', initial.accentColor],
    ['folderMaterial', initial.folderMaterial],
    ['launchpadBackgroundImage', initial.backgroundImage],
    ['launchpadBackgroundSource', initial.backgroundSource],
    ['launchpadBackgroundOverlay', initial.backgroundOverlay],
    ['launchpadBackgroundBlur', initial.backgroundBlur],
    ['launchpadLabelTone', initial.labelTone],
    ['selectedForegroundTone', initial.selectedForegroundTone],
    ['autoExtractThemeColor', true],
  ])
  const snapshot = new Map()
  const storage = {
    values,
    snapshot,
    failSnapshot: false,
    failKey: null,
    image: originalImage,
    saves: 0,
    open() {
      const exports = {}
      const modules = {
        '@tauri-apps/plugin-store': {
          LazyStore: class {
            constructor() {
              return Object.assign(snapshot, {
                save: async () => {
                  if (storage.failSnapshot) throw new Error('snapshot failed')
                },
              })
            }
          },
        },
        './appearancePolicy': policy,
        './storePath': { storePath: file => file },
        './appearancePresets': presets,
        './appearance': {
          loadBackgroundOriginal: async () => storage.image,
          getSavedAppearance: async () => ({
            accentColor: values.get('themeAccentColor'),
            folderMaterial: values.get('folderMaterial'),
            backgroundImage: values.get('launchpadBackgroundImage'),
            backgroundOverlay: values.get('launchpadBackgroundOverlay'),
            backgroundBlur: values.get('launchpadBackgroundBlur'),
            labelTone: values.get('launchpadLabelTone'),
            selectedForegroundTone: values.get('selectedForegroundTone'),
          }),
        },
        './settingsStore': {
          getSetting: async key => values.get(key),
          setSetting: async (key, value) => {
            if (storage.failKey === key) {
              storage.failKey = null
              throw new Error('write failed')
            }
            values.set(key, value)
          },
          saveSettings: async () => storage.saves++,
        },
      }
      runInNewContext(compiled, { exports, require: name => modules[name] })
      return exports
    },
  }
  return storage
}

test('switching and reopening keeps the first appearance, its framing and extraction preference', async () => {
  const storage = makeStorage()
  const session = storage.open()
  const current = await session.loadAppearanceProfile()
  assert.ok(matchesAppearance(current, initial))
  await session.saveAppearancePreset(dark, current)
  assert.ok(matchesAppearance(await session.loadAppearanceProfile(), dark))
  await session.saveAppearancePreset(coast, dark)
  assert.equal(storage.saves, 2)
  assert.equal(storage.values.get('autoExtractThemeColor'), true)
  storage.image = 'data:image/png;base64,bmV3'
  const reopened = storage.open()
  const original = await reopened.getOriginalAppearance(await reopened.loadAppearanceProfile())
  assert.ok(matchesAppearance(original, initial))
  assert.equal(
    await reopened.getCropOriginal(coast.backgroundImage, original),
    coast.backgroundImage
  )
  assert.equal(await reopened.getCropOriginal(initial.backgroundImage, original), originalImage)
  assert.equal(await reopened.getCropOriginal('', original), null)
  await reopened.saveAppearancePreset(original, coast)
  assert.ok(matchesAppearance(await reopened.loadAppearanceProfile(), initial))
})

test('failed snapshot blocks changes until retry and a partial write restores the prior profile', async () => {
  const storage = makeStorage()
  storage.failSnapshot = true
  const session = storage.open()
  await assert.rejects(session.saveAppearancePreset(light, initial), /snapshot failed/)
  assert.equal(storage.saves, 0)
  assert.ok(matchesAppearance(await session.loadAppearanceProfile(), initial))
  storage.failSnapshot = false
  storage.failKey = 'launchpadBackgroundBlur'
  await assert.rejects(session.saveAppearancePreset(campfire, initial), /write failed/)
  assert.ok(matchesAppearance(await session.loadAppearanceProfile(), initial))
  await session.saveAppearancePreset(orchard, initial)
  assert.ok(matchesAppearance(await session.loadAppearanceProfile(), orchard))
  assert.ok(matchesAppearance(storage.snapshot.get('profile'), initial))
})
