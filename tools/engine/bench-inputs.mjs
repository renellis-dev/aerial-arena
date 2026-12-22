import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdirSync,writeFileSync,symlinkSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {unzipSync} from 'fflate'
import {arenaIds} from '../../src/catalog.ts'
import {roster} from '../../src/challengers.ts'
import {builtinPilot} from '../builtin-pilot.mjs'
import {sha} from '../invite/draw.mjs'
import {root} from './artifact.mjs'

export const base='a91b558e12cb4c8b6f72394aa394f977150cf46d'

// The second eight use different public identities but identical programs.
// In the file cup, mirrored starts must therefore give each twin equal totals.
export function leaguePilots(seats){
  const entries=roster.map(builtinPilot)
  const copies=seats===8?[]:entries.map(text=>text.replace('id: arena.','id: trial.').replace('callsign: ','callsign: 复赛'))
  assert.equal(entries.length+copies.length,seats)
  return {entries,copies}
}

// Extract only the trusted reference commit into a fresh temporary tree.
export function referenceTree(dir){
  const tree=join(dir,'original')
  const bytes=execFileSync('git',['archive','--format=zip',base,'package.json','package-lock.json','examples','src','tools'],
    {cwd:root,maxBuffer:32*1024*1024})
  for(const [file,body]of Object.entries(unzipSync(bytes))){
    if(file.endsWith('/'))continue
    const dest=join(tree,file)
    mkdirSync(dirname(dest),{recursive:true})
    writeFileSync(dest,body)
  }
  symlinkSync(join(root,'node_modules'),join(tree,'node_modules'),'junction')
  return tree
}
export async function reference(dir,file){
  return import(pathToFileURL(join(referenceTree(dir),'tools/duet',file)))
}
export function trials(round){
  return Array.from({length:768},(_,i)=>{
    const seed=41+i+round*768,map=arenaIds[seed%arenaIds.length]
    return {options:{map,seed},plan:[{steps:120,blue:{right:.49*Math.sin(seed),up:.21,thrust:.5},
      red:{pointer:{right:Math.cos(seed),up:.06},thrust:.55}}]}
  })
}
export const serial=lab=>jobs=>jobs.map(({options,plan})=>lab.branch(lab.start(options),plan))
async function measure(name,run){
  const start=performance.now()
  const result=await run()
  const ms=performance.now()-start
  const ticks=Array.isArray(result)?result.reduce((n,r)=>n+r.state.tick,0):result.rows.reduce((n,r)=>n+r.tick,0)
  assert.ok(ticks>0)
  // Hash every sample, final state, or complete practice report outside
  // the timer. The work and order must match before comparing speeds.
  const digest=sha(JSON.stringify(result))
  console.log(name,ms.toFixed(1)+' ms',ticks+' ticks',digest.slice(0,16))
  return {ms,digest}
}
export async function bench(name,methods,inputs){
  console.log('\n'+name)
  const times=methods.map(()=>[]),digests=[]
  for(const [i,input] of inputs.entries()){
    let expected
    for(const [j,[label,fn]]of methods.entries()){
      const {ms,digest}=await measure((i===0?'cold':i)+' '+label,()=>fn(input))
      expected??=digest
      assert.equal(digest,expected)
      times[j].push(ms)
      if(!j)digests.push(digest)
    }
  }
  const median=a=>a.slice(1).sort((x,y)=>x-y)[1]
  const sum=a=>a.reduce((x,y)=>x+y,0)
  for(const [j,[label]]of methods.entries()){
    const a=times[j],b=times[0]
    console.log(label,'cold', (b[0]/a[0]).toFixed(2)+'x','warm median',median(a).toFixed(1)+' ms',
      (median(b)/median(a)).toFixed(2)+'x','total',(sum(b)/sum(a)).toFixed(2)+'x')
  }
  return {digests,total:sum(times[0])}
}
