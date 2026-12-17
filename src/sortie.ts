import {BRAIN,bot,calls,create,sense,step,type Slot,type Action,type Match} from './core.ts'
import {compile} from './brain.ts'
import {PilotFault,PilotTimeout,validateBudget} from './pilotFault.ts'
import {arenaIds,matchSetup,type Arena} from './catalog.ts'
import {packed} from './payload.ts'
import {parsePilotFile,sha256} from './pilotFile.ts'
import {flyingStyles,type BuiltinPilot} from './pilotProfile.ts'
import {checkpoint,checkEvery,sortieEngine,type Decision,type Sortie,type PilotRef} from './sortieReplay.ts'
export {replaySortie,forkSortie,snapshotAtOrBefore,sortieEngine,type Sortie} from './sortieReplay.ts'

export const defaultInterruptLimit=50,defaultMatchLimit=50000

// A contestant is a complete .pilot.js file or one of the three built-in IDs.
export async function contestant(source:string){
  if(Object.hasOwn(flyingStyles,source)){
    const builtin=source as BuiltinPilot
    const sha=await sha256('builtin:'+sortieEngine.commit+':'+builtin)
    const ref:PilotRef={callsign:calls[builtin],sha256:sha,builtin}
    return {ref,kit:matchSetup().blue,source}
  }
  const p=await parsePilotFile(source)
  if(p.engine!==sortieEngine.version)throw Error(p.callsign+' 需要版本 '+p.engine)
  const ref:PilotRef={callsign:p.callsign,sha256:p.sha256}
  return {ref,kit:packed({jet:p.jet,gun:p.gun,missile:'standard'},p.pack),source}
}

type Limits={interruptLimit?:number,matchInterruptLimit?:number}
type Options=Limits&{map:Arena,seed:number,blue:string,red:string,snapshots?:boolean,runtime?:string}
async function simulate({map,seed,blue,red,interruptLimit=defaultInterruptLimit,matchInterruptLimit=defaultMatchLimit,
  snapshots=false,runtime}:Options,maxDecisions:number,onFrame?:(frame:Match)=>void){
  if(!arenaIds.includes(map)||!Number.isSafeInteger(seed))throw Error('开局无效')
  validateBudget(interruptLimit,matchInterruptLimit)
  const players=await Promise.all([contestant(blue),contestant(red)])
  const setup={map,seed,physics:'realistic' as const,blue:players[0].kit,red:players[1].kit}
  const state=create(false,seed,setup)
  const actions:Decision[]=[],checks:Sortie['checks']=[],events:Sortie['events']=[]
  const pilots:[PilotRef,PilotRef]=[players[0].ref,players[1].ref]
  const record={format:2 as const,engine:{...sortieEngine},...runtime?{runtime}:{},setup,pilots,interruptLimit,matchInterruptLimit,events,actions}
  const programs:Partial<Record<Slot,Awaited<ReturnType<typeof compile>>>>={}
  // Retire only the failed VM. Host and referee errors must still abort.
  function retire(slot:Slot,error:unknown){
    if(!(error instanceof PilotTimeout||error instanceof PilotFault))throw error
    events.push({...error.event,tick:state.tick,slot})
    programs[slot]?.dispose()
    delete programs[slot]
  }
  function decide(slot:Slot):Action{
    const builtin=players[slot].ref.builtin
    if(builtin)return bot(sense(state,slot),builtin)
    try{return programs[slot]?.tick(sense(state,slot))??{}}
    catch(e){retire(slot,e);return {}}
  }
  try{
    for(const slot of [0,1] as const){
      if(players[slot].ref.builtin)continue
      try{programs[slot]=await compile(players[slot].source,{interruptLimit,matchInterruptLimit})}
      catch(e){retire(slot,e)}
    }
    onFrame?.(state)
    while(state.winner===null&&state.tick<maxDecisions*BRAIN){
      if(state.tick%BRAIN===0)actions.push(JSON.parse(JSON.stringify([decide(0),decide(1)])))
      step(state,actions[actions.length-1])
      onFrame?.(state)
      if(state.tick%checkEvery===0||state.winner!==null)
        checks.push(await checkpoint(state,record,checks.at(-1)?.tick??0,snapshots))
    }
    return {record,state,checks}
  }finally{for(const p of Object.values(programs))p.dispose()}
}

export async function recordSortie(options:Options,onFrame?:(frame:Match)=>void){
  const {record,state,checks}=await simulate(options,Infinity,onFrame)
  const {tick,winner,reason}=state
  if(winner===null)throw Error('未到终局')
  const life:[number,number]=[state.p[0].life,state.p[1].life]
  const sortie={...record,checks,result:{tick,winner,reason,life,stateHash:checks.at(-1)!.hash}}
  return {sortie,state}
}

// Two fixed smoke tests. These partial simulations never enter the standings.
export async function preflight(source:string,limits:Limits={}){
  const trials=[]
  for(const slot of [0,1] as const){
    const seed=slot?17171:11011,map=slot?'pillars':'coast'
    const {record,state}=await simulate({...limits,map,seed,blue:slot?'hunter':source,red:slot?source:'hunter'},200)
    trials.push({map,seed,slot,tick:state.tick,decisions:record.actions.length,events:record.events})
  }
  return {ok:trials.every(t=>!t.events.length),trials}
}
