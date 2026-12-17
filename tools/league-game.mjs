// Shared by Node and the optional headless-browser recorder.
import {HZ,LIMIT} from '../src/core.ts'
import {recordSortie,replaySortie} from '../src/sortie.ts'

export {preflight} from '../src/sortie.ts'
export const runtime='Node '+globalThis.process?.version
export async function record(options){
  const {sortie}=await recordSortie(options)
  return JSON.stringify(sortie)+'\n'
}
export async function verify(json){
  const sortie=JSON.parse(json)
  let contact=false,lastLoss=0,life=200
  const state=await replaySortie(sortie,s=>{
    if(s.collision)contact=true
    const remaining=s.p[0].life+s.p[1].life
    if(remaining<life)lastLoss=s.tick
    life=remaining
  })
  const outcomes={contact:+contact,collisionEnd:+(state.reason==='空中相撞'),timeLimit:+(state.tick>=LIMIT),
    quietEnd:+(state.tick-lastLoss>=30*HZ),timeoutEvents:sortie.events.filter(e=>e.type==='timeout').length,
    faultEvents:sortie.events.length,matchLimitEvents:sortie.events.filter(e=>e.type==='match_cpu_limit').length}
  return {events:sortie.events,blue:sortie.pilots[0].callsign,red:sortie.pilots[1].callsign,...sortie.result,outcomes}
}
