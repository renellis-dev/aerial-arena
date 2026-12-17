import {readFile} from 'node:fs/promises'
import {create,step,sense,BRAIN} from '../src/core.ts'
import {matchSetup} from '../src/catalog.ts'
import {compile} from '../src/brain.ts'
import {createHash} from 'node:crypto'
import {cpus,release} from 'node:os'

console.log(process.version,release(),cpus()[0].model)
const setup=matchSetup(new URLSearchParams({map:'pillars'})),seed=10
const sources=await Promise.all(['pilot','rival'].map(id=>readFile('examples/'+id+'.js','utf8')))
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
async function match(){
  const s=create(false,seed,setup),counts=[[],[]],actions=[]
  const pilots=await Promise.all(sources.map(src=>compile(src)))
  try{
    while(s.winner===null){
      if(s.tick%BRAIN===0){
        actions.push(pilots.map((p,i)=>p.tick(sense(s,i))))
        pilots.forEach((p,i)=>counts[i].push(p.interrupts))
      }
      step(s,actions.at(-1))
    }
    return {counts,tick:s.tick,winner:s.winner,hash:digest([actions,s])}
  }finally{pilots.forEach(p=>p.dispose())}
}
const first=await match(),runs=10
console.log({setup,seed,runs,tick:first.tick,winner:first.winner,hash:first.hash})
for(const row of first.counts)console.log({n:row.length,hist:Object.fromEntries([...new Set(row)].map(v=>[v,row.filter(x=>x===v).length])),hash:digest(row)})
let differentCounts=0,differentActionsOrResult=0
for(let i=1;i<runs;i++){
  const next=await match()
  if(JSON.stringify(first.counts)!==JSON.stringify(next.counts))differentCounts++
  if(first.hash!==next.hash)differentActionsOrResult++
}
console.log({differentCounts,differentActionsOrResult})
const view=sense(create(false,seed,setup),0)
function stats(values){
  const a=values.toSorted((x,y)=>x-y)
  return [0,.1,.5,.9,1].map(q=>+a[Math.floor(q*(a.length-1))].toFixed(3))
}
// Sample actual 14 ms interruptions, always on fresh VMs, excluding load time.
for(const loop of ['x=(x+1)|0','x=Math.sin(x+.1)','x=JSON.stringify(v).length']){
  const hits=[],ms=[]
  for(let i=-5;i<40;i++){
    const p=await compile('function pilot(v){let x=0;while(true){'+loop+'}}')
    const start=performance.now()
    try{p.tick(view);throw Error('missing interruption')}
    catch(e){
      if(e.event?.unit!=='ms')throw e
      if(i>=0){hits.push(e.event.interrupts);ms.push(performance.now()-start)}
    }finally{p.dispose()}
  }
  console.log({loop,n:hits.length,interrupts:stats(hits),ms:stats(ms)})
}

// The VM's polling interval can straddle calls. Compare whole sequences.
const traces=[]
for(let i=0;i<runs;i++){
  const trace=[]
  const p=await compile('function pilot(){let x=0;for(let i=0;i<23500;i++)x+=i;return {up:x%2}}',
    {interruptLimit:50})
  try{for(let j=0;j<40;j++){p.tick(view);trace.push(p.interrupts)}}finally{p.dispose()}
  traces.push(trace)
}
console.log({repeatedInput:traces[0],distinctTraces:new Set(traces.map(digest)).size})
