import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'vite'
import {mockIPC,clearMocks} from '@tauri-apps/api/mocks'
import {F1} from '../contracts/tests/fixtures.ts'
import {readLayoutStrict,writePersistedLayout} from '../../icon-grid/services/layoutStore.ts'
import {setLayoutHistoryPaused} from '../../layout-library/layoutLibrary.ts'
const [bundle]=await build({logLevel:'error',build:{write:false,lib:{entry:'src/components/ai/cli/protocol.ts',formats:['es']},rollupOptions:{output:{inlineDynamicImports:true}}}})
globalThis.window=globalThis
const {handleCli}=await import('data:text/javascript;base64,'+Buffer.from(bundle.output.find(o=>o.isEntry).code).toString('base64'))
async function setup(t){
 const db=new Map(),policy={revision:1,entries:[]}
 const local=new Map();window.localStorage={getItem:k=>local.get(k)??null,setItem:(k,v)=>local.set(k,v),removeItem:k=>local.delete(k)}
 window.confirm=async()=>true
 setLayoutHistoryPaused(true)
 t.after(()=>{clearMocks();setLayoutHistoryPaused(false)})
 mockIPC((name,{key,payload,expectedRevision})=>{
 if(name==='ai_memory')return structuredClone(policy)
 if(name==='get_layout_payload')return db.get(key)??null
 assert.equal(name,'set_layout_payload');assert.equal(expectedRevision,JSON.parse(db.get(key)??'{}').revision??0);db.set(key,payload)
 })
 const layout=structuredClone(F1.initial.scroll)
 await writePersistedLayout(layout,'scroll',0,false)
 const icons=layout.items.filter(i=>i.type==='icon').map(({key})=>({id:key,name:key,item_type:'executable',path:'C:\\private\\'+key}))
 const values={...F1.initial.settings,iconSize:'medium',launchpadGridViewMode:'scroll'}
 const host={env:{current:()=>({icons,customNames:{},launchpadGridViewMode:'scroll'}),refresh(){}},measure:async()=>F1.final.preview.measurement,port:{read:async keys=>Object.fromEntries(keys.map(k=>[k,{saved:values[k],effective:values[k]}])),async write(changes,guard){guard();for(const c of changes)values[c.key]=c.after.saved}}}
 const run=(input,caller='cli:1:123')=>handleCli({command:'call',input:JSON.parse(JSON.stringify({apiVersion:1,...input})),caller},host).catch(e=>{throw Error(`${input.action}: ${e.message}`)})
 return {run,values,policy,layout}
}
for(const id of ['settings.plan'])test(`EXT-01 ${id}: discovery, validation, approval, persisted readback and undo`,async t=>{
 const {run,values,layout}=await setup(t)
 const args={changes:[{op:'set',key:'iconSize',value:'small'}]}
 const call={id,version:1,args}
 const catalog=await run({action:'list'})
 assert.ok(catalog.items.some(c=>c.id===id&&c.parameters&&!c.unavailableReason))
 await run({...call,action:'validate'})
 const {planId,revision}=await run({...call,action:'preview'})
 const ref={planId,revision}
 await assert.rejects(run({...ref,action:'submit'},'cli:2:123'),/missing/)
 const read=async()=>values.iconSize
 const before=await read()
 assert.equal((await run({...ref,action:'submit'})).state,'applied')
 assert.equal(await read(),'small')
 assert.equal((await run({...ref,action:'submit'})).state,'applied')
 assert.equal((await run({...ref,action:'undo'})).state,'undone')
 assert.equal(await read(),before)
})
test('EXT-01 rejects injected grants, unsupported versions, cancelled and revoked tasks',async t=>{
 const {run,values}=await setup(t)
 const call={action:'preview',id:'settings.plan',version:1,args:{changes:[{op:'set',key:'iconSize',value:'small'}]}}
 await assert.rejects(run({...call,apiVersion:2}),/unsupported-version/)
 await assert.rejects(run({...call,approved:true}),/invalid/)
 const {planId,revision}=await run(call)
 await run({action:'cancel',planId,revision})
 await assert.rejects(run({action:'submit',planId,revision}),/conflict/)
 await run({action:'revoke'})
 await assert.rejects(run({action:'result',planId,revision}),/missing/)
 assert.equal(values.iconSize,'medium')
})
