import { readLayoutStrict } from '../../icon-grid/services/layoutStore'
import { readPreferencePolicy } from '../preferences/index'
import { equal } from '../plans/layout'
import { ensure } from '../plans/journal'
import { gridKeys } from '../settings/index'
import { readScenarios, type Scenario, type ScenarioState } from '../scenarios/store'
import type { LibrarySnapshot } from '../resources/library/model'
import type { SettingKey } from '../contracts/index'
import { keys } from './search/options'
import { searchService } from './search/service'
import type { ProductInput } from './task'

// Snapshot handles stay private. Saving a copy intentionally reads the versioned
// scene, not today's desktop. A new capture must still match the selected fields.
export function sceneBaseline(input:ProductInput,state:ScenarioState,libraries:Record<Scenario['mode'],LibrarySnapshot>,profile:Awaited<ReturnType<typeof searchService.preferences>>,catalogCurrent:()=>Promise<boolean>,live:()=>boolean){
 const {settings,policy,host}=input
 return async (scene:Scenario,copy=false)=>{
   ensure(live(),'cancelled')
   if(!copy){
     const fields=keys(scene.search)
     if(fields.length){
       const latest=await searchService.preferences()
       ensure(fields.every(k=>latest.settings[k]===profile.settings[k]&&latest.expected(k)===profile.expected(k)),'conflict')
       if(fields.some(k=>k==='sortBy'||k==='maxResultsPerPage'))ensure(latest.migrationPending===profile.migrationPending,'conflict')
     }
     const selected=new Set(Object.keys(scene.settings) as SettingKey[])
     if(scene.layout){
       for(const key of gridKeys)selected.add(key)
       selected.add('launchpadGridViewMode')
       ensure(equal(await readLayoutStrict(scene.mode),libraries[scene.mode].current)&&await catalogCurrent(),'conflict')
     }
     if(selected.has('launchpadBackgroundImage')||selected.has('launchpadBackgroundSource')){
       selected.add('launchpadBackgroundImage');selected.add('launchpadBackgroundSource');selected.add('autoExtractThemeColor')
     }
     if(selected.size){
       const current=await host.observe([...selected])
       for(const k of selected)ensure(equal(current.saved[k],settings.saved[k])&&equal(current.effective?.[k],settings.effective?.[k])&&!!current.unavailable?.includes(k)===!!settings.unavailable?.includes(k),'conflict')
     }
   }
   // Re-read after IPC, then let the service check the live grant synchronously
   // immediately before CAS. No stale or missing policy means permission.
   ensure(equal(await readScenarios(),state)&&equal(await readPreferencePolicy(),policy)&&live(),'conflict')
 }
}
