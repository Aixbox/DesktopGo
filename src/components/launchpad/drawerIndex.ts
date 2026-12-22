import type { AppLanguage, DesktopIcon } from '@/types'

export interface DrawerGroup {
  letter: string
  items: { icon: DesktopIcon; name: string }[]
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
    const letter = /^[a-z]/i.test(name) ? name[0].toUpperCase() : '#'
    byLetter.get(letter)!.items.push({ icon, name })
  }

  const collator = new Intl.Collator(language, { sensitivity: 'base', numeric: true })
  for (const { items } of groups) {
    items.sort((a, b) => collator.compare(a.name, b.name))
  }
  return groups
}
