// Rebuild the actual seat binaries, without creating an event or starting
// a clock. Only use the pinned reference tree, never an entrant's code.
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {cpus} from 'node:os'
import {Worker} from 'node:worker_threads'
import {base,reference,trials,serial,bench} from '../engine/bench-inputs.mjs'
import {root} from '../engine/artifact.mjs'
import {artifacts} from './pack.mjs'
import {capacity} from '../invite/parallel.mjs'
import {sha} from '../invite/draw.mjs'

const require=createRequire(import.meta.url)
const cache=join(root,'.cache')
mkdirSync(cache,{recursive:true})
const dir=mkdtempSync(join(cache,'engine-'))

function load(name,bundle){
  const file=join(dir,name+'.cjs'),worker=join(dir,name+'-worker.cjs')
  writeFileSync(file,bundle.info['physics.cjs'])
  writeFileSync(worker,bundle.portable['Judge/pilot-worker.cjs'])
  return {lab:require(file),worker}
}
function practice(worker,bundle){
  const coaches=bundle.coachFiles
  const w=new Worker(worker,{workerData:{coaches}})
  function run(seed){
    const job=seed=>({args:{file:coaches.gull,vs:'pressure',map:'all',seed,pairs:2},judge:bundle.judge})
    const payload=Array.isArray(seed)?{batches:seed.map(job)}:job(seed)
    return new Promise((ok,bad)=>{
      function reply(m){
        if(m.beat)return
        w.off('message',reply);w.off('error',bad)
        if(m.error)bad(Error(m.error))
        else ok(m.data)
      }
      w.once('error',bad)
      w.on('message',reply)
      w.postMessage({op:'practice',payload})
    })
  }
  return {run,close:()=>w.terminate()}
}

try{
  console.log(base,process.version,process.platform,cpus()[0].model,capacity(),'workers')
  const original=await reference(dir,'pack.mjs')
  const old=load('old',await original.artifacts())
  const bundle=await artifacts(),current=load('current',bundle)
  const pool=current.lab.createPool()
  try{
    await bench('6 maps x 128 openings, 120 decisions each',[
      ['old',serial(old.lab)],['serial',serial(current.lab)],['pool',pool.run]],[0,1,2,3].map(trials))
  }finally{await pool.close()}
  const before=practice(old.worker,bundle),after=practice(current.worker,bundle)
  const seeds=[17,19,21,23]
  let baseline
  try{
    baseline=await bench('practice gull vs pressure, 6 maps x 2 pairs',[
      ['old',before.run],['current',after.run]],seeds)
  }finally{await Promise.all([before.close(),after.close()])}
  // A single --pairs=8 command submits the same four reports together.
  const start=performance.now(),combined=practice(current.worker,bundle)
  try{
    const {batches}=await combined.run(seeds)
    const ms=performance.now()-start
    assert.deepEqual(batches.map(b=>sha(JSON.stringify(b))),baseline.digests)
    console.log('96 games from cold start',baseline.total.toFixed(1),'->',ms.toFixed(1),'ms',
      (baseline.total/ms).toFixed(2)+'x')
  }finally{await combined.close()}
}finally{rmSync(dir,{recursive:true,force:true,maxRetries:3})}
