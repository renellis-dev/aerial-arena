// This module deliberately has no runtime dependency on QuickJS or pilot code.
import {BRAIN,HZ,LIMIT,create,step,type Action,type Match,type Slot} from './core.ts'
import {arenaIds,type Setup} from './catalog.ts'
import {jetIds} from './fleet.ts'
import {packed,parsePack,primaryIds} from './payload.ts'
import {sha256} from './pilotFile.ts'
import type {BuiltinPilot} from './pilotProfile.ts'
import type {TimeoutEvent} from './brain.ts'

// Identity of the frozen simulation baseline, shared by the CLI and offline page.
export const sortieEngine=Object.freeze({version:'0.31.1',commit:'0837243'} as const)
export const checkEvery=10*HZ
export type PilotRef={callsign:string,sha256:string,builtin?:BuiltinPilot}
type Check={tick:number,hash:string,inputHash:string}
export type Decision=[Action,Action]
export type Sortie={
  format:1,engine:typeof sortieEngine,setup:Setup&{seed:number,physics:'realistic'},
  pilots:[PilotRef,PilotRef],interruptLimit:number,events:(TimeoutEvent&{tick:number,slot:Slot})[],
  actions:Decision[],checks:Check[],result:{tick:number,winner:Slot|2,reason:string}
}

export async function checkpoint(state:Match,record:Omit<Sortie,'checks'|'result'>,from:number):Promise<Check>{
  // Preserve -0 and optional fields in the state. Also detect changed inputs
  // that happened to have no physical effect (e.g. an empty inventory).
  const snapshot=JSON.stringify(state,(_,v)=>v===undefined?'@undefined':Object.is(v,-0)?'@-0':v)
  const hash=await sha256(snapshot)
  const {setup,pilots,interruptLimit,actions,events}=record
  const inputHash=await sha256(JSON.stringify([setup,pilots,interruptLimit,
    actions.slice(from/BRAIN,Math.ceil(state.tick/BRAIN)),events.filter(e=>e.tick>=from&&e.tick<state.tick)]))
  return {tick:state.tick,hash,inputHash}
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
  if(s?.format!==1)throw Error('不支持的录像格式')
  if(s.engine?.version!==sortieEngine.version||s.engine.commit!==sortieEngine.commit)
    throw Error('录像来自 '+s.engine?.version+' / '+s.engine?.commit+'，请使用对应构建')
  const {setup,result,actions,checks,pilots,events,interruptLimit}=s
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
  if(!Number.isInteger(interruptLimit)||!Number.isSafeInteger(interruptLimit*6)||interruptLimit<1||!Array.isArray(events)||events.length>2||
    new Set(events.map(e=>e.slot)).size!==events.length||events.some(e=>
      e.type!=='timeout'||e.unit!=='interrupts'||![0,1].includes(e.slot)||pilots[e.slot].builtin||
      !['load','tick'].includes(e.phase)||e.phase==='load'&&e.tick!==0||
      e.limit!==interruptLimit*(e.phase==='load'?6:1)||e.interrupts!==e.limit||
      !Number.isInteger(e.tick)||e.tick<0||e.tick>=result.tick||e.tick%BRAIN))throw Error('录像预算事件无效')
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
      for(const e of s.events)if(tick>=e.tick&&Object.keys(pair[e.slot]).length)throw Error('超时后存在操作，帧 '+tick)
    }
    step(state,pair)
    if(state.tick%checkEvery===0||state.winner!==null||state.tick===s.result.tick){
      const expected=s.checks[index++],actual=await checkpoint(state,s,from)
      if(expected?.tick!==actual.tick||expected.hash!==actual.hash||expected.inputHash!==actual.inputHash){
        throw Error('录像来自 '+s.engine.version+'，首次校验失败在帧 '+actual.tick+'（上次边界 '+from+'）')
      }
      from=state.tick
    }
    onFrame?.(state)
  }
  const {tick,winner,reason}=s.result
  if(state.tick!==tick||state.winner!==winner||state.reason!==reason)throw Error('录像终局不符，帧 '+state.tick)
  return state
}

export async function forkSortie(s:Sortie,tick:number):Promise<Match>{
  if(!Number.isInteger(tick)||tick<0||tick>=s.result.tick)throw Error('接管点须在终局前')
  let fork:Match|undefined
  await replaySortie(s,state=>{if(state.tick===tick)fork=structuredClone(state)})
  if(!fork)throw Error('未找到接管帧')
  return fork
}
