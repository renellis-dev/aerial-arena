import {BRAIN,bot,calls,create,sense,step,type Slot,type Action,type Match} from './core.ts'
import {compile,PilotTimeout} from './brain.ts'
import {arenaIds,matchSetup,type Arena} from './catalog.ts'
import {packed} from './payload.ts'
import {parsePilotFile,sha256} from './pilotFile.ts'
import {flyingStyles,type BuiltinPilot} from './pilotProfile.ts'
import {checkpoint,checkEvery,sortieEngine,type Decision,type Sortie,type PilotRef} from './sortieReplay.ts'
export {replaySortie,forkSortie,sortieEngine,type Sortie} from './sortieReplay.ts'

export const defaultInterruptLimit=50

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

type Options={map:Arena,seed:number,blue:string,red:string,interruptLimit?:number}
export async function recordSortie({map,seed,blue,red,interruptLimit=defaultInterruptLimit}:Options,
  onFrame?:(frame:Match)=>void):Promise<{sortie:Sortie,state:Match}>{
  if(!arenaIds.includes(map)||!Number.isSafeInteger(seed))throw Error('开局无效')
  if(!Number.isInteger(interruptLimit)||interruptLimit<1||!Number.isSafeInteger(interruptLimit*6))throw Error('中断预算无效')
  const players=await Promise.all([contestant(blue),contestant(red)])
  const setup={map,seed,physics:'realistic' as const,blue:players[0].kit,red:players[1].kit}
  const state=create(false,seed,setup)
  const actions:Decision[]=[],checks:Sortie['checks']=[],events:Sortie['events']=[]
  const record:Omit<Sortie,'checks'|'result'>={format:1,engine:{...sortieEngine},setup,
    pilots:[players[0].ref,players[1].ref],interruptLimit,events,actions}
  const programs:Partial<Record<Slot,Awaited<ReturnType<typeof compile>>>>={}
  // Prototype rule: after one timeout retire that VM and hold neutral inputs.
  // Let the ordinary match rules resolve the result. Other errors abort recording.
  function timeout(slot:Slot,error:unknown){
    if(!(error instanceof PilotTimeout))throw error
    events.push({...error.event,tick:state.tick,slot})
    programs[slot]?.dispose()
    delete programs[slot]
  }
  function decide(slot:Slot):Action{
    const builtin=players[slot].ref.builtin
    if(builtin)return bot(sense(state,slot),builtin)
    try{return programs[slot]?.tick(sense(state,slot))??{}}
    catch(e){timeout(slot,e);return {}}
  }
  try{
    for(const slot of [0,1] as const){
      if(players[slot].ref.builtin)continue
      try{programs[slot]=await compile(players[slot].source,{interruptLimit})}
      catch(e){timeout(slot,e)}
    }
    onFrame?.(state)
    while(state.winner===null){
      // Use exactly the JSON-representable values that will be replayed.
      if(state.tick%BRAIN===0)actions.push(JSON.parse(JSON.stringify([decide(0),decide(1)])))
      step(state,actions[actions.length-1])
      onFrame?.(state)
      if(state.tick%checkEvery===0||state.winner!==null)
        checks.push(await checkpoint(state,record,checks.at(-1)?.tick??0))
    }
    const {tick,winner,reason}=state
    return {sortie:{...record,checks,result:{tick,winner,reason}},state}
  }finally{for(const p of Object.values(programs))p.dispose()}
}
