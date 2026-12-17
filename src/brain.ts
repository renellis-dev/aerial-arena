import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import {newQuickJSWASMModuleFromVariant} from 'quickjs-emscripten-core'
import type {Action,Observation} from './core.ts'
import {aimRequest} from './aero.ts'
import {PilotFault,PilotTimeout,validateBudget,type TimeoutEvent} from './pilotFault.ts'
import {specials} from './payload.ts'
export {PilotTimeout,type TimeoutEvent} from './pilotFault.ts'

const engine=()=>newQuickJSWASMModuleFromVariant((variant as any).default || variant)
const axes=['right','up','thrust','roll','bankKey','rudder']
const commands=[...axes,'bodyAxes','boost','flaps','fire','manual','level','lowAssist','missile','flare','reload','pod']
let modulePromise:ReturnType<typeof engine>|undefined
type Budget={interruptLimit?:number,matchInterruptLimit?:number}
export async function compile(source:string,options:Budget={}) {
  const {interruptLimit,matchInterruptLimit}=options
  if(interruptLimit!==undefined)validateBudget(interruptLimit,matchInterruptLimit)
  else if(matchInterruptLimit!==undefined)throw Error('整局预算需要单次中断预算')
  if(source.length>32768) throw new Error('代码最多 32768 个字符')
  const quick=await (modulePromise??=engine())
  const vm=quick.newContext()
  vm.runtime.setMemoryLimit(8*1024*1024)
  vm.runtime.setMaxStackSize(256*1024)
  let deadline=0,count=0,total=0,limit=0,interrupted=false
  vm.runtime.setInterruptHandler(()=>{
    count++;total++
    interrupted=interruptLimit===undefined?performance.now()>deadline:count>=limit||total>=(matchInterruptLimit??Infinity)
    return interrupted
  })
  // Parsing the whole pilot at startup can coincide with a cold WASM
  // compilation. Keep the per-decision budget independent of that one cost.
  function run(src:string,phase:TimeoutEvent['phase']='tick') {
    const exhausted=(limit:number)=>new PilotTimeout({type:'match_cpu_limit',phase,unit:'interrupts',limit,interrupts:total})
    if(matchInterruptLimit!==undefined&&total>=matchInterruptLimit)throw exhausted(matchInterruptLimit)
    count=0;interrupted=false
    if(interruptLimit===undefined){
      limit=phase==='load'?80:14
      deadline=performance.now()+limit
    }else limit=phase==='load'?6*interruptLimit:interruptLimit
    const r=vm.evalCode(src,'pilot.js')
    if(r.error){
      if(interrupted){
        r.error.dispose()
        if(matchInterruptLimit!==undefined&&total>=matchInterruptLimit)throw exhausted(matchInterruptLimit)
        throw new PilotTimeout({type:'timeout',phase,unit:interruptLimit===undefined?'ms':'interrupts',limit,interrupts:count})
      }
      const message=vm.dump(r.error)
      r.error.dispose()
      const kind=message?.name==='InternalError'&&message.message==='out of memory'?'oom':'crash'
      const detail=typeof message?.message==='string'?message.message:typeof message==='string'?message:'求值失败'
      throw new PilotFault(detail.slice(0,150),kind,phase)
    }
    const res=vm.getString(r.value)
    r.value.dispose()
    return res
  }
  try{
    run('"use strict";\n'+source+'\n;if(typeof pilot!=="function")throw Error("需要定义 pilot(view) 函数"); "ok"','load')
  }catch(e){vm.dispose();throw e}
  return {
    get interrupts(){return count},
    get totalInterrupts(){return total},
    tick(view:Observation):Action{
      const raw=run('JSON.stringify(pilot('+JSON.stringify(view)+'))')
      if(raw.length>1024)throw new PilotFault('操作对象最多 1024 个字符','output_limit')
      if(!raw.startsWith('{'))throw new PilotFault('pilot 应返回一个操作对象')
      let out
      try{out=JSON.parse(raw)}catch{throw new PilotFault('操作对象无法解析')}
      const clean:Record<string,number|boolean>={}
      for(const k of commands){
        if (!(k in out)) continue
        if(axes.includes(k)? !Number.isFinite(out[k]):typeof out[k]!=='boolean')
          throw new PilotFault(k+' 的类型不正确')
        clean[k]=out[k]
      }
      const command:Action={...clean}
      // The program supplies the direction itself. No other seat or future
      // frame is consulted. The same instructor controls a player's cursor.
      if(Object.hasOwn(out,'pointer')){
        const p=out.pointer
        if(!p||!Number.isFinite(p.right)||!Number.isFinite(p.up))throw new PilotFault('pointer 需要有限的 right 和 up')
        if(command.manual||command.bodyAxes)throw new PilotFault('pointer 不能与手动轴同时使用')
        if(view.self.realistic){
          const limit=(n:number)=>Math.max(-1,Math.min(1,n))
          Object.assign(command,aimRequest(view.self,limit(p.right),limit(p.up),true))
        }
      }
      if(Object.hasOwn(out,'select')){
        if(!specials.includes(out.select))throw new PilotFault('select 必须是有效的挂载编号')
        command.select=out.select
      }
      return command
    },
    dispose(){vm.dispose()}
  }
}
