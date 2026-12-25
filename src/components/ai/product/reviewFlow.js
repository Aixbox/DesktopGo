import test from 'node:test'
import assert from 'node:assert/strict'
import * as React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {renderModule} from '../renderAiTestModule.js'
import {readLayoutStrict,writePersistedLayout} from '../../icon-grid/services/layoutStore.ts'

const capture={settings:[],search:['matchPath'],layout:false,rules:{}}
const protect=(state,topic)=>{state.entries=[{topic,choice:'protect',paused:false,origin:'user'}]}
async function open(f,options={}){
 const {c}=f
 c.choose({kind:'settings'},{product:'scenes',...options})
 await c.localProduct(false)
 return c.get().product.scenes
}
async function save(f,selection=capture){
 const s=await open(f)
 const result=await s.service.save(s.context,0,'Work',selection)
 assert.ok(result.ok,JSON.stringify(result));return result.value.id
}
async function stage(f,id){
 await f.c.localProduct(false)
 const p=f.c.get().product
 await p.call('scene.preview',{id});return {...p.state.scenePreview,...p.scenes}
}
const approve=(s,plan=s.plan,direction='submit')=>s.approve(plan,direction,new AbortController().signal)
const apply=(s,ticket,plan=s.plan,direction='submit')=>s.service.confirm(plan,ticket.request,ticket.scopes,direction)
const settle=()=>new Promise(setImmediate)
export function reviewFlow(setup){
 for(const topic of ['settings','search'])test(`PRO-01 actual scene search mutation blocked by ${topic}`,async t=>{
  const f=setup(t,'scenes'),id=await save(f)
  f.db.set('search.matchPath','true');protect(f.state,topic)
  const preview=await stage(f,id)
  assert.equal(preview.blocked,true);assert.equal(preview.plan,null);assert.equal(f.db.get('search.matchPath'),'true');assert.equal(f.state.writes.length,0)
 })
 test('PRO-01 check latest policy after approval before writing search or undoing',async t=>{
   const f=setup(t,'scenes'),id=await save(f)
   f.db.set('search.matchPath','true')
   const first=await stage(f,id),ticket=await approve(first)
   protect(f.state,'settings');assert.equal((await apply(first,ticket)).ok,false);assert.equal(f.state.writes.length,0)
   protect(f.state,'theme')
   const second=await stage(f,id)
   f.saved.iconSize='large'
   assert.ok((await apply(second,await approve(second))).ok)
   const applied=(await second.service.get(second.plan)).value
   assert.equal(f.db.get('search.matchPath'),'false')
   const s=await open(f),undo=await approve(s,applied,'undo')
   protect(f.state,'search');assert.equal((await apply(s,undo,applied,'undo')).ok,false)
   assert.equal(f.state.writes.length,1)
   f.state.entries=[]; const fresh=await open(f)
   assert.ok((await apply(fresh,await approve(fresh,applied,'undo'),applied,'undo')).ok)
   assert.equal(f.db.get('search.matchPath'),'true')
 })
 test('PRO-01 reject old selected fields and revoked copies, not unrelated values',async t=>{
  const f=setup(t,'scenes'),s=await open(f)
  f.db.set('search.matchPath','true');f.saved.iconSize='large'
  for(const selection of [capture,{...capture,search:[],settings:['iconSize']}]){
    const result=await s.service.save(s.context,0,'Stale',selection)
    assert.equal(result.reason,'conflict');assert.equal((await s.service.read()).revision,0)
  }
  const saved=await s.service.save(s.context,0,'Other',{...capture,search:['matchCase']})
  assert.ok(saved.ok,JSON.stringify(saved))
  const fresh=await open(f);f.state.revision++
  const copy=await fresh.service.save(fresh.context,1,'Copy',saved.value.id)
  assert.equal(copy.ok,false);assert.equal((await fresh.service.read()).revision,1)
 })
 test('PRO-01 an independent grouping rule is not a settings mutation',async t=>{
  const f=setup(t,'scenes'),id=await save(f,{...capture,search:[],rules:{grouping:'sidebar'}})
  protect(f.state,'settings');const s=await stage(f,id)
  assert.ok((await apply(s,await approve(s))).ok)
  assert.equal((await s.service.read()).rules.grouping,'sidebar')
 })
 for(const mode of ['paged','scroll'])test(`PRO-01 ${mode} native-host rehearsal: stale layout, W10 exit, return to owner without application`,async t=>{
  const f=setup(t,'scenes');f.saved.launchpadGridViewMode=mode
  const layout=(ids)=>({geometryKey:mode,items:['git','steam','pin'].map(key=>({type:'icon',key})),dockKeys:['pin'],...(mode==='scroll'?{scrollGroups:[{id:'a',name:'Apps',icon:'grid',itemIds:ids}],scrollGroupItemsExplicit:true,slots:null}:{slots:[...ids,null,null],pageSize:4})})
  await writePersistedLayout(layout(['git','steam']),mode,0,false)
  const selection={...capture,search:[],layout:true}
  const id=await save(f,selection)
  const old=await open(f)
  await writePersistedLayout(layout(['steam','git']),mode,(await readLayoutStrict(mode)).revision,false)
  assert.equal((await old.service.save(old.context,1,'Stale',selection)).reason,'conflict')
  const s=await stage(f,id)
  assert.ok(s.plan,JSON.stringify(s.notices))
  await s.showLayout(s.plan)
  const frame=f.events.findLast(e=>e.payload?.action==='show')
  assert.ok(frame)
  f.send(frame,'apply');await settle();await settle()
  assert.ok(f.events.some(e=>e.payload?.action==='clear'))
  assert.equal(f.c.get().product.scenes.requested?.planId,s.plan.planId)
  assert.equal(f.c.get().review,undefined);assert.equal((await s.service.get(s.plan)).value.state,'preview')
  await s.showLayout(s.plan);await s.service.cancel(s.plan)
  assert.equal(f.events.at(-1).payload.action,'clear')
  assert.equal((await s.service.get(s.plan)).value.state,'cancelled')
  assert.equal((await readLayoutStrict(mode)).revision,2)
 })
 test('OPS-01 unsupported personal actions blocked before either native decision, preview still available',async t=>{
   const f=setup(t,'models'),{c,state,calls}=f
   c.choose({kind:'chat'},{product:'models',backup:true});await c.localProduct(false)
   const p=c.get().product;await p.call('product.models');await p.models.check()
   let dialogs=0;globalThis.confirm=async()=>{dialogs++;return true};state.fail=true
   await p.models.confirm({id:'product.switchModel',version:1,args:{snapshot:p.state.models.snapshot,target:'second'}})
   await p.models.confirm({id:'product.installUpdate',version:1,args:{snapshot:p.state.update.release.snapshot,target:p.state.update.release.version}})
   assert.equal(dialogs,0);assert.equal(p.state.notice,'backup-required');assert.equal(state.config.model,'first');assert.ok(!calls.includes('install_app_update'))
   const s=await open(f,{backup:true});assert.equal((await s.service.save(s.context,0,'No',capture)).ok,false)
 })
 test('MEM-01 actual composer passes suggestion and backup locks to /memory and the model switch',async t=>{
  const {c}=setup(t,'preferences')
  const Empty=()=>null
  const {AiOrganizeComposer}=renderModule('./AiOrganizeComposer.tsx',{
   react:React,'framer-motion':{useReducedMotion:()=>true,AnimatePresence:Empty,motion:{}},'lucide-react':new Proxy({},{get:()=>Empty}),
   '@/lib/i18n':{translate:s=>s},'@/lib/aiConfigStore':{AI_EFFORT_LABELS:{}},'./aiOrganizePanelModel':{getPromptPresets:()=>[]},
   './AiInspector':{AiInspector:({structuredRules})=>structuredRules},'./preferences/PreferenceEditor':{PreferenceEditor:({busy})=>React.createElement('button',{disabled:busy},'Rules')}
  })
  for(const flags of [{suggest:true},{suggest:false,backup:true},{suggest:false,backup:false}]){
   c.choose({kind:'chat'},flags)
   const html=renderToStaticMarkup(React.createElement(AiOrganizeComposer,{conversation:c,sessionsLoaded:true,inspector:'memory',composerValue:'',phase:'idle',queuedPrompts:[]}))
   assert.equal(/<button disabled="">Rules/.test(html),!!(flags.suggest||flags.backup))
   assert.equal(/<button[^>]+disabled=""[^>]+title="切换模型"/.test(html),!!(flags.suggest||flags.backup))
  }
 })
}
