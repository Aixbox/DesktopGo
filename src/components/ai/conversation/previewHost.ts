import { refuse } from '../contracts/index'
import type { connectLaunchpadPreview } from '../preview/client'
import { matches } from '../preview/protocol'
import type { Workspace } from './workspace'
import type { State } from './state'

type Host=Parameters<typeof connectLaunchpadPreview>[0]
type Client=Awaited<ReturnType<typeof connectLaunchpadPreview>>
export function previewHost(ws:Workspace,ports:Pick<Host,'image'|'snapshot'>,live:()=>boolean,get:()=>State,client:()=>Client|undefined,update:(s:Partial<State>)=>void,error:(e:unknown)=>void):Host{
  const scene=get().selection.product==='scenes'
  return {
    ...ports,
    plans:scene?{...ws.plans,edit:async()=>refuse('denied'),revise:async()=>refuse('denied')}:ws.plans,
    onPlan(next){
      if(!live())return
      update({review:undefined,manual:next.revision})
      void ws.load(next,true).catch(error)
    },
    onDismiss(ref){
      if(!live())return
      if(scene)get().product?.scenes?.dismiss(ref)
      update({shown:false,review:undefined})
    },
    onApply(ref){
      if(!live())return
      const state=get()
      if(scene){
        // W10 only returns focus to the owner. W08's generic confirmation must
        // never accept a detached scene plan or spend the scene's approval.
        void state.product?.scenes?.requestReview(ref).catch(error)
        return
      }
      if(!state.plan||!matches(state.plan,ref))return
      if(state.active||state.pending){void client()?.show(ref).catch(error);return}
      update({review:'submit'})
    },
    onError(e){
      if(!live())return
      update({shown:false});error(e);void client()?.clear().catch(()=>{})
    },
  }
}
