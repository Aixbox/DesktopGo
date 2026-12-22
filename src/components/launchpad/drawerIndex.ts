import type { AppLanguage, DesktopIcon } from '@/types'

export interface DrawerGroup {
  letter: string
  items: { icon: DesktopIcon; name: string }[]
}

export function getAdjacentPopulatedDrawerGroup(
  groups: readonly DrawerGroup[],
  currentLetter: string | undefined,
  direction: -1 | 1
): string | undefined {
  const currentIndex = groups.findIndex(group => group.letter === currentLetter)
  let index = currentIndex < 0 ? (direction > 0 ? 0 : groups.length - 1) : currentIndex + direction

  while (index >= 0 && index < groups.length) {
    if (groups[index].items.length > 0) return groups[index].letter
    index += direction
  }
  return undefined
}

const PINYIN_INITIALS = [
  ['A', '阿'],
  ['B', '八'],
  ['C', '擦'],
  ['D', '搭'],
  ['E', '额'],
  ['F', '发'],
  ['G', '嘎'],
  ['H', '哈'],
  ['J', '击'],
  ['K', '喀'],
  ['L', '拉'],
  ['M', '妈'],
  ['N', '拿'],
  ['O', '哦'],
  ['P', '趴'],
  ['Q', '七'],
  ['R', '然'],
  ['S', '撒'],
  ['T', '他'],
  ['W', '挖'],
  ['X', '西'],
  ['Y', '压'],
  ['Z', '匝'],
] as const

const HAN_CHARACTER = /^\p{Script=Han}$/u
const pinyinCollator = new Intl.Collator('zh-Hans-u-co-pinyin', {
  sensitivity: 'base',
  numeric: true,
})

function getInitial(name: string): string {
  const firstCharacter = Array.from(name)[0]
  if (!firstCharacter) return '#'
  if (/^[a-z]$/i.test(firstCharacter)) return firstCharacter.toUpperCase()
  if (!HAN_CHARACTER.test(firstCharacter)) return '#'

  let initial = '#'
  for (const [letter, representative] of PINYIN_INITIALS) {
    if (pinyinCollator.compare(firstCharacter, representative) >= 0) initial = letter
  }
  return initial
}

export function buildDrawerIndex(
  icons: readonly DesktopIcon[],
  customNames: Readonly<Record<string, string>>,
  language: AppLanguage
): DrawerGroup[] {
  const groups: DrawerGroup[] = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ#', letter => ({
    letter,
    items: [],
  }))
  const byLetter = new Map(groups.map(group => [group.letter, group]))
  for (const icon of icons) {
    if (icon.hiddenEntry || ('hidden' in icon && icon.hidden)) continue
    const name = customNames[icon.path]?.trim() || icon.name.trim()
    const letter = getInitial(name)
    byLetter.get(letter)!.items.push({ icon, name })
  }

  const collator =
    language === 'zh'
      ? pinyinCollator
      : new Intl.Collator(language, { sensitivity: 'base', numeric: true })
  for (const { items } of groups) {
    items.sort((a, b) => collator.compare(a.name, b.name))
  }
  return groups
}
