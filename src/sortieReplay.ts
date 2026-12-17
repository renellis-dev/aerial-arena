// This module deliberately has no runtime dependency on QuickJS or pilot code.
import {BRAIN,HZ,LIMIT,create,step,type Action,type Match,type Slot} from './core.ts'
import {arenaIds,type Setup} from './catalog.ts'
import {jetIds} from './fleet.ts'
import {packed,parsePack,primaryIds} from './payload.ts'
import {sha256} from './pilotFile.ts'
import type {BuiltinPilot} from './pilotProfile.ts'
import {validateBudget,type TimeoutEvent,type ProgramEvent} from './pilotFault.ts'

// Identity of the frozen simulation baseline, shared by the CLI and offline page.
export const sortieEngine=Object.freeze({version:'0.31.1',commit:'0837243'} as const)
export const checkEvery=10*HZ
export type PilotRef={callsign:string,sha256:string,builtin?:BuiltinPilot}
type Check={tick:number,hash:string,inputHash:string,snapshot?:unknown}
export type Fault=(TimeoutEvent|ProgramEvent)&{tick:number,slot:Slot}
export type Decision=[Action,Action]
export type Sortie={
  engine:typeof sortieEngine,runtime?:string,setup:Setup&{seed:number,physics:'realistic'},
  pilots:[PilotRef,PilotRef],interruptLimit:number,events:Fault[],
  actions:Decision[],checks:Check[]
}&({format:1,matchInterruptLimit?:never,result:Outcome}|
   {format:2,matchInterruptLimit:number,result:Outcome&{life:[number,number],stateHash:string}})
type Outcome={tick:number,winner:Slot|2,reason:string}

const serialize=(state:Match)=>JSON.stringify(state,(_,v)=>v===undefined?'@undefined':Object.is(v,-0)?'@-0':v)

export async function checkpoint(state:Match,record:Omit<Sortie,'checks'|'result'>,from:number,storeSnapshot=false):Promise<Check>{
  // Preserve -0 and optional fields in the state. Also detect changed inputs
  // that happened to have no physical effect (e.g. an empty inventory).
  const snapshot=serialize(state)
  const hash=await sha256(snapshot)
  const {setup,pilots,interruptLimit,actions,events}=record
  // Format 1 never had a match budget. Its original hash must remain readable.
  const limits=record.format===1?interruptLimit:[interruptLimit,record.matchInterruptLimit,record.runtime]
  const inputHash=await sha256(JSON.stringify([setup,pilots,limits,
    actions.slice(from/BRAIN,Math.ceil(state.tick/BRAIN)),events.filter(e=>e.tick>=from&&e.tick<state.tick)]))
  return {tick:state.tick,hash,inputHash,...storeSnapshot?{snapshot:JSON.parse(snapshot)}:{}}
}

const numeric=new Set(['right','up','thrust','roll','bankKey','rudder','cursorX','cursorY','cursorLimit',
  'legEnd','legSide','lastTurn','swapUntil','restUntil'])
const flags=new Set(['bodyAxes','boost','flaps','fire','manual','level','lowAssist','missile','flare','reload','pod'])
function validAction(a:Action){
  return a&&typeof a==='object'&&!Array.isArray(a)&&Object.entries(a).every(([key,v])=>{
    if(numeric.has(key))return Number.isFinite(v)
    if(flags.has(key))return typeof v==='boolean'
    if(typeof v!=='string')return false
    if(key==='select')return ['standard','swift','horizon'].includes(v)
    return key==='leg'&&['open','reverse','settle','pass','search','split','space'].includes(v)
  })
}

function validate(s:Sortie){
  if(s?.format!==1&&s?.format!==2)throw Error('不支持的录像格式')
  if(s.engine?.version!==sortieEngine.version||s.engine.commit!==sortieEngine.commit)
    throw Error('录像来自 '+s.engine?.version+' / '+s.engine?.commit+'，请使用对应构建')
  const {setup,result,actions,checks,pilots,events,interruptLimit}=s
  if(s.runtime!==undefined&&(s.format!==2||typeof s.runtime!=='string'||!s.runtime||s.runtime.length>100))
    throw Error('录像运行环境无效')
  if(!setup||!arenaIds.includes(setup.map)||setup.physics!=='realistic'||!Number.isSafeInteger(setup.seed))
    throw Error('录像开局无效')
  for(const kit of [setup.blue,setup.red]){
    if(!kit||!jetIds.includes(kit.jet)||!primaryIds.some(id=>id===kit.gun)||!kit.pack||
      parsePack(kit.pack)!==kit.pack||packed(kit,kit.pack).missile!==kit.missile)throw Error('录像整备无效')
  }
  if(!Array.isArray(pilots)||pilots.length!==2||pilots.some(p=>!p||typeof p.callsign!=='string'||
    !p.callsign.trim()||typeof p.sha256!=='string'||!/^[0-9a-f]{64}$/.test(p.sha256)||p.builtin!==undefined&&!['rookie','hunter','ace'].includes(p.builtin)))
    throw Error('录像飞行员无效')
  if(!result||!Number.isInteger(result.tick)||result.tick<1||result.tick>LIMIT||
    !Array.isArray(actions)||actions.length!==Math.ceil(result.tick/BRAIN)||
    !Array.isArray(checks)||checks.length!==Math.ceil(result.tick/checkEvery))throw Error('录像长度或校验点数量无效')
  validateBudget(interruptLimit,s.matchInterruptLimit)
  if((s.format===2)!==(s.matchInterruptLimit!==undefined))throw Error('录像格式与整局预算不符')
  if(checks.some((c,i)=>c?.tick!==Math.min((i+1)*checkEvery,result.tick)))throw Error('录像校验点位置无效')
  if(!Array.isArray(events)||events.length>2||new Set(events.map(e=>e?.slot)).size!==events.length||
    events.some(e=>!validFault(s,e)))throw Error('录像故障事件无效')
}

function validFault(s:Sortie,e:Fault){
  if(!e||![0,1].includes(e.slot)||s.pilots[e.slot].builtin||
    !['load','tick'].includes(e.phase)||e.phase==='load'&&e.tick!==0||
    !Number.isInteger(e.tick)||e.tick<0||e.tick>=s.result.tick||e.tick%BRAIN)return false
  if(s.format===1&&e.type!=='timeout')return false
  if(e.type==='timeout'||e.type==='match_cpu_limit'){
    const limit=e.type==='timeout'?s.interruptLimit*(e.phase==='load'?6:1):s.matchInterruptLimit
    return limit!==undefined&&e.unit==='interrupts'&&e.limit===limit&&e.interrupts===limit
  }
  return ['invalid','crash','output_limit','oom'].includes(e.type)
}

// Independent preview only. Verify the saved frame against its digest,
// preserving undefined fields and -0, without advancing the simulation.
export async function snapshotAtOrBefore(s:Sortie,tick:number):Promise<Match|undefined>{
  validate(s)
  if(!Number.isInteger(tick)||tick<0||tick>s.result.tick)throw Error('预览帧无效')
  const check=s.checks.filter(c=>c.tick<=tick&&c.snapshot!==undefined).at(-1)
  if(!check)return
  const text=JSON.stringify(check.snapshot)
  if(await sha256(text)!==check.hash)throw Error('录像快照损坏，帧 '+check.tick)
  const state=JSON.parse(text)
  function decode(o:Record<string,unknown>){
    for(const [k,v] of Object.entries(o)){
      if(v==='@undefined')o[k]=undefined
      else if(v==='@-0')o[k]=-0
      else if(v&&typeof v==='object')decode(v as Record<string,unknown>)
    }
  }
  if(state?.tick!==check.tick)throw Error('录像快照位置错误')
  decode(state)
  return state
}

// Observer receives a borrowed frame. Copy with clone() before retaining it.
export async function replaySortie(s:Sortie,onFrame?:(frame:Match)=>void):Promise<Match>{
  validate(s)
  const state=create(false,s.setup.seed,s.setup)
  onFrame?.(state)
  let from=0,index=0
  while(state.winner===null){
    const tick=state.tick,pair=s.actions[Math.floor(tick/BRAIN)]
    if(tick%BRAIN===0){
      if(!Array.isArray(pair)||pair.length!==2||!validAction(pair[0])||!validAction(pair[1]))
        throw Error('录像动作无效，帧 '+tick)
      for(const e of s.events)if(tick>=e.tick&&Object.keys(pair[e.slot]).length)throw Error('故障后存在操作，帧 '+tick)
    }
    step(state,pair)
    if(state.tick%checkEvery===0||state.winner!==null||state.tick===s.result.tick){
      const expected=s.checks[index++],actual=await checkpoint(state,s,from)
      if(expected?.tick!==actual.tick||expected.hash!==actual.hash||expected.inputHash!==actual.inputHash){
        const runtime=s.runtime?' / '+s.runtime:''
        throw Error('录像来自 '+s.engine.version+runtime+'，首次校验失败在帧 '+actual.tick+'（上次边界 '+from+'）')
      }
      if(expected.snapshot!==undefined&&JSON.stringify(expected.snapshot)!==serialize(state))
        throw Error('录像快照不符，帧 '+state.tick)
      from=state.tick
    }
    onFrame?.(state)
  }
  const {tick,winner,reason}=s.result
  if(state.tick!==tick||state.winner!==winner||state.reason!==reason)throw Error('录像终局不符，帧 '+state.tick)
  if(s.format===2&&(s.result.stateHash!==s.checks.at(-1)?.hash||
    !Array.isArray(s.result.life)||s.result.life.length!==2||state.p.some((p,i)=>p.life!==s.result.life[i])))
    throw Error('录像终局摘要不符，帧 '+tick)
  return state
}

export async function forkSortie(s:Sortie,tick:number):Promise<Match>{
  if(!Number.isInteger(tick)||tick<0||tick>=s.result.tick)throw Error('接管点须在终局前')
  let fork:Match|undefined
  await replaySortie(s,state=>{if(state.tick===tick)fork=structuredClone(state)})
  if(!fork)throw Error('未找到接管帧')
  return fork
}
