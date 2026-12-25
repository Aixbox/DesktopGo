import type { SettingKey } from '../contracts/index'
import { describeSetting } from '../settings/catalog'
import type { PreferenceImpact, PreferenceTopic } from './index'

/** Resolve effects from trusted domain keys, not scene picker sections or model labels. */
export function settingImpact(key: SettingKey): PreferenceImpact {
  const { category } = describeSetting(key)
  const topics: PreferenceTopic[] = ['settings']
  if (category === 'theme' || category === 'wallpaper') topics.push('theme')
  if (category === 'icons' || key === 'iconManagerViewMode' || key === 'showHiddenIconsEntry')
    topics.push('icons')
  if (category === 'grid') topics.push('layout')
  if (key === 'dockEnabled') topics.push('dock')
  if (key === 'launchpadGridViewMode') topics.push('sidebar')
  if (key === 'searchShortcut' || key === 'fileDialogSearchEnabled') topics.push('search')
  return { id: key, topics }
}
export function searchImpact(id:string,operation:'search.save'|'search.open'):PreferenceImpact {
  return {id,topics:operation==='search.save'?['settings','search']:['search']}
}
