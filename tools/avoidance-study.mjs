// Paired counterfactual. Run from the repository root on Node 24.
// node tools/avoidance-study.mjs .cache/avoidance 4
import {Worker,workerData,parentPort,isMainThread} from 'node:worker_threads'
import {mkdir,writeFile,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {BRAIN,HZ,LIMIT,skyDist} from '../src/core.ts'
import {arenaIds,matchSetup} from '../src/catalog.ts'
import {formatPilotFile} from '../src/pilotFile.ts'
import {recordSortie,sortieEngine} from '../src/sortie.ts'

const [dir='.cache/avoidance',count='4',mode='always']=process.argv.slice(2)
if(!['always','late'].includes(mode))throw Error('实验模式须为 always 或 late')
const start=isMainThread?(mode==='late'?LIMIT/HZ-30:0):workerData.start
const maps=arenaIds,opponents=['rookie','hunter','ace','rival']
const files=workerData?.files??{}
if(isMainThread)for(const name of ['pilot','avoid-lead','rival']){
  const read=id=>readFile('examples/'+id+'.js','utf8')
  const code=name==='avoid-lead'?await read('pilot')+'\nconst avoidAfter = '+start+'\n'+await read(name):await read(name)
  files[name]=formatPilotFile({...matchSetup().blue,author:'examples',callsign:name,engine:sortieEngine.version},code)
}

async function play({map,seed,opponent,slot},name){
  const other=files[opponent]??opponent,me=files[name]
  let last=0,life=200,first=null,leadSteps=0,farSteps=0
  const {sortie,state}=await recordSortie({map,seed,blue:slot?other:me,red:slot?me:other},s=>{
    const a=s.p[slot],b=s.p[1-slot]
    if(a.life+b.life<life)last=s.tick
    life=a.life+b.life
    if(s.winner===null&&a.life>b.life){
      if(s.tick>=start*HZ&&s.tick%BRAIN===0&&first===null)first=s.tick
      leadSteps++
      if(skyDist(a,b)>3000)farSteps++
    }
  })
  assert.deepEqual(sortie.events,[])
  const {tick,winner,reason}=state
  const margin=state.p[slot].life-state.p[1-slot].life
  const score=winner===2 ? .5 : +(winner===slot)
  const time=reason==='时间结束'
  return {first,leadSteps,farSteps,tick,margin,reason,time,quiet:tick-last>=30*HZ,score,
    drawRule:time ? .5 : score,marginRule:time ? .5+margin/200 : score,hash:sortie.result.stateHash}
}

const sum=(rows,key)=>rows.reduce((a,b)=>a+Number(b[key]),0)
function totals(rows){
  const n=rows.length
  return {n,wins:rows.filter(r=>r.score===1).length,draws:rows.filter(r=>r.score===.5).length,
    losses:rows.filter(r=>!r.score).length,time:sum(rows,'time'),quiet:sum(rows,'quiet'),
    leadSeconds:sum(rows,'leadSteps')/HZ,farLeadSeconds:sum(rows,'farSteps')/HZ,
    points:sum(rows,'score'),timeDrawPoints:sum(rows,'drawRule'),timeMarginPoints:sum(rows,'marginRule')}
}
function summarize(rows){
  return {control:totals(rows.map(r=>r.control)),avoid:totals(rows.map(r=>r.avoid)),
    better:rows.filter(r=>r.avoid.score>r.control.score).length,worse:rows.filter(r=>r.avoid.score<r.control.score).length}
}
// Resample whole map/seed blocks within each map. Both seats, every opponent
// and both strategy variants stay together. A descriptive interval only.
function interval(rows){
  const byMap=maps.map(map=>{
    const games=rows.filter(r=>r.map===map)
    return [...new Set(games.map(g=>g.seed))].map(seed=>games.filter(g=>g.seed===seed))
  })
  let x=20261217
  const draw=a=>a[Math.floor(a.length*((x=(Math.imul(1664525,x)+1013904223)>>>0)/2**32))]
  const estimates=Array.from({length:2000},()=>{
    const sample=byMap.flatMap(blocks=>blocks.flatMap(()=>draw(blocks)))
    return sample.reduce((v,r)=>v+r.avoid.score-r.control.score,0)/sample.length
  }).sort((a,b)=>a-b)
  return [estimates[49],estimates[1949]]
}

if(isMainThread){
  if(!Number.isSafeInteger(+count)||+count<1)throw Error('每图种子数无效')
  await mkdir(dir,{recursive:true})
  for(const [name,src] of Object.entries(files))await writeFile(join(dir,name+'.pilot.js'),src,{flag:'wx'})
  const jobs=[]
  for(let i=0;i<+count;i++)for(const [m,map] of maps.entries()){
    for(const opponent of opponents)for(const slot of [0,1])
      jobs.push({map,seed:1000+i*maps.length+m,opponent,slot})
  }
  const workers=6
  const chunks=await Promise.all(Array.from({length:workers},(_,i)=>new Promise((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url),{workerData:{files,start,jobs:jobs.filter((_,j)=>j%workers===i)}})
    worker.once('error',reject)
    worker.once('message',resolve)
    worker.once('exit',code=>{if(code)reject(Error('对照进程退出 '+code))})
  })))
  const rows=chunks.flat().sort((a,b)=>a.seed-b.seed||opponents.indexOf(a.opponent)-opponents.indexOf(b.opponent)||a.slot-b.slot)
  assert.equal(rows.length,jobs.length)
  assert.ok(rows.every(r=>r.control.first===null||r.control.first>=start*HZ))
  const summary={all:summarize(rows),triggered:summarize(rows.filter(r=>r.control.first!==null)),delta95:interval(rows),
    byOpponent:Object.fromEntries(opponents.map(p=>[p,summarize(rows.filter(r=>r.opponent===p))])),
    byMap:Object.fromEntries(maps.map(m=>[m,summarize(rows.filter(r=>r.map===m))]))}
  await writeFile(join(dir,'study.json'),JSON.stringify({start,summary,rows},null,2)+'\n',{flag:'wx'})
  console.log(JSON.stringify(summary,null,2))
}else{
  const rows=[]
  for(const job of workerData.jobs){
    const control=await play(job,'pilot'),avoid=await play(job,'avoid-lead')
    assert.equal(control.first,avoid.first)
    if(control.first===null)assert.deepEqual(control,avoid)
    rows.push({...job,control,avoid})
  }
  parentPort.postMessage(rows)
}
