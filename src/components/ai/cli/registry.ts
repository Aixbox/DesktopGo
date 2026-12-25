import { int,obj,opt } from '@earendil-works/pi-schema'
import {refuse,success,type Authority,type OperationContext,type CapabilityRegistry} from '../contracts/index'
import { registerHelp } from '../product/local'
import {createBackupFlow,backupTarget} from '../product/backup/flow'
import {createSkillStore} from '../skills/store'
import {registerSkillCapabilities} from '../skills/capabilities'
import {readScenarios} from '../scenarios/store'
import {createCategoryService,registerCategoryCapabilities,CATEGORY_TABLE} from '../resources/categories/index'
import {iconAuditCapability,pageIconAudit,scanIconAudit} from '../resources/audit/index'
import {registerLibraryCapabilities,type LibrarySnapshot} from '../resources/library/index'
import {listLayoutVersions} from '../../layout-library/layoutLibrary'
import {unwrap} from '../plans/journal'
import type {Inventory} from '../conversation/scope'
import {safeLabel} from './public'

export const reads=['settings.query','settings.validate','group.query','widget.query','assistant.selection','help.search','help.diagnose','backup.status','skills.search','skills.load','scene.list','library.list','resources.icons.audit','resources.categories.query']
export const drafts=['settings.plan','group.edit','group.create','group.move','group.sort','group.reorder','group.merge','group.delete','group.plan','layout.arrange','folder.create','folder.rename']
export const routes=[...reads,...drafts]
export async function registerPublic(registry:CapabilityRegistry,authority:Authority,context:OperationContext,inventory:Inventory,id:string){
 const add=(...ids:string[])=>{context.scope={...context.scope,allowedIds:[...new Set([...context.scope.allowedIds,...ids])]}}
 add('help',backupTarget,CATEGORY_TABLE,'scenes',`library:${inventory.mode}`)
 registerHelp(registry,false,()=>{})
 createBackupFlow(authority).register(registry)
 registerCategoryCapabilities(registry,createCategoryService(authority))
 const store=createSkillStore({getItem:key=>localStorage.getItem(key),setItem(){throw Error()}},undefined,()=>false)
 if(id.startsWith('skills.'))add(...unwrap(store.list()).map(s=>s.id))
 registerSkillCapabilities(registry,{store,current:()=>null})
 let library:LibrarySnapshot|null=null
 if(id==='library.list'){
 const versions=await listLayoutVersions(inventory.mode)
 add(...versions.map(v=>v.id))
 library={...inventory,current:inventory.layout,baseline:context.baseline,versions,layouts:new Map()}
 }
 registerLibraryCapabilities(registry,()=>library,{create:async()=>refuse('denied')})
 const paging=obj({offset:opt(int({minimum:0,maximum:100000})),limit:opt(int({minimum:1,maximum:30}))})
 registry.register({id:'scene.list',version:1,description:'本机场景摘要 / Scenes',aliases:['场景','scenarios'],objectTypes:['scene'],dependencies:[],risk:'L0',previewable:false,recoverable:false,parameters:paging,resolve:()=>success(['scenes']),async execute({offset=0,limit=10}){
 const {scenarios}=await readScenarios()
 return success({items:scenarios.slice(offset,offset+limit).map(s=>({id:s.id,name:safeLabel(s.name),mode:s.mode})),nextCursor:offset+limit<scenarios.length?offset+limit:null})
 }})
 const ids=inventory.icons.map(i=>i.id).filter(key=>context.scope.allowedIds.includes(key)&&!context.scope.protectedIds.includes(key))
 registry.register({id:iconAuditCapability.id,description:iconAuditCapability.purpose,aliases:['体检','audit'],version:1,objectTypes:['visibleIcon'],risk:'L0',dependencies:[],previewable:false,recoverable:false,parameters:paging,resolve:()=>success(ids),async execute({offset,limit},{signal}){
 const report=await scanIconAudit({authorizedVisibleIds:ids,signal})
 return report.status==='ok'?success(pageIconAudit(report,offset,limit)):refuse('unavailable')
 }})
}
