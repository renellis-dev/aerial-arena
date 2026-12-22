// Repeatable local comparisons. No submissions, seat files or real events.
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync,statSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {cpus,availableParallelism} from 'node:os'
import {gunzipSync} from 'node:zlib'
import {buildPhysics} from '../invite/bundle.mjs'
import {policy,totals,commitment} from '../duet/cup-policy.mjs'
import {eventsOf,runCupStage} from '../duet/cup-round.mjs'
import {cupScores} from '../duet/cup-scores.mjs'
import {watchCup} from '../duet/cup-view.mjs'
import {hostPlan,checkHostJobs} from '../duet/concurrency.mjs'
import {publicFile,privateFile} from '../invite/io.mjs'
import {builtinPilot} from '../builtin-pilot.mjs'
import {frozenBuild} from '../frozen-351.mjs'
import {candidate} from './runner.mjs'
import {root,hash,portable,localKernel,loadLocalBundle} from './artifact.mjs'
import {base,reference,bench,serial,trials,leaguePilots} from './bench-inputs.mjs'

const args=process.argv.slice(2)
const league=args.find(a=>a.startsWith('--league'))
const final=args.includes('--final')
const viewer=args.includes('--viewer')
const requestedJobs=args.find(a=>a.startsWith('--jobs='))
if(args.some(arg=>!/^--(native|cup|lab|league(=8|=16)?|jobs=\d+|final|viewer)$/.test(arg))||(requestedJobs||final||viewer)&&!league)
  throw Error('用法　node tools/engine/benchmark.mjs [--lab] [--native] [--cup] [--league[=8|16] [--final] [--jobs=N] [--viewer]]')
const workers=requestedJobs?checkHostJobs(Number(requestedJobs.slice(7))):undefined
const require=createRequire(import.meta.url)
async function lab(dir){
  async function load(name,options){
    const {bytes}=await buildPhysics(options)
    let lib
    if(options?.native)lib=loadLocalBundle(options,bytes)
    else{
      const file=join(dir,name+'.cjs')
      writeFileSync(file,bytes)
      lib=require(file)
    }
    assert.equal(lib.backend??'js',name,'当前环境未启用 '+name)
    return [name,serial(lib)]
  }
  const methods=[await load('js',null),await load('wasm',portable())]
  if(args.includes('--native'))methods.push(await load('native',localKernel()))
  await bench('Serial, full trajectories, previous JS optimizations enabled',methods,[0,1,2,3].map(trials))
}

// The new, additional generator stamp is absent on historical recordings.
// Verify both original digests first, then omit only that stamp and compare
// entire JSON records (including actions, checkpoints and pilot interrupts).
function compare(dir,index){
  const phase=index.phase
  function tape(bytes){
    const {record,sha256}=JSON.parse(bytes)
    assert.equal(hash(JSON.stringify(record)),sha256)
    assert.equal(record.engine.runner,index.judge.runner)
    delete record.engine.runner
    return hash(JSON.stringify(record))
  }
  const rows=index.rows.map(row=>{
    const log=privateFile(dir,phase,'results',row.no+'.json')
    const bytes=readFileSync(publicFile(dir,phase,row.path))
    const raw=readFileSync(log+'.gz')
    const journal=JSON.parse(readFileSync(log))
    assert.equal(hash(bytes),row.sha256)
    assert.equal(hash(bytes),journal.digest)
    assert.equal(hash(raw),journal.raw)
    return {...row,sha256:tape(bytes),raw:tape(gunzipSync(raw))}
  })
  const files=['events.csv','overview.csv'].map(name=>hash(readFileSync(publicFile(dir,phase,name))))
  const {runner,...judge}=index.judge
  return hash(JSON.stringify([{...index,judge,rows},files]))
}

function checkTwins(index){
  assert.equal(Object.keys(index.scores.maps).length,index.config.maps.length)
  for(const {board}of [index.scores,...Object.values(index.scores.maps)]){
    const values=new Map(board.map(({id,...line})=>[id,line]))
    assert.equal(values.size,16)
    for(let i=0;i<8;i++)assert.deepEqual(values.get(index.seats[i]),values.get(index.seats[i+8]))
  }
}

function checkPersonal(dir,{seats,rows,phase,scores}){
  assert.ok(rows.every((g,i)=>g.no===i+1&&!g.faults.length))
  const planned=totals(seats.length)
  const count=phase==='first'?planned.personal:planned.finalPerSeat
  for(const line of scores.pilots){
    assert.equal(line.games,count)
    assert.equal(line.wins+line.losses+line.draws,count)
    assert.equal(Object.keys(line.byEnemy).length,seats.length-1)
    for(const stats of Object.values(line.byEnemy))assert.equal(stats.games,count/(seats.length-1))
  }
  for(const id of seats){
    const games=rows.filter(r=>r.blue===id||r.red===id)
    const allowed=new Set(games.map(g=>g.no)),finished=new Set()
    assert.equal(allowed.size,count)
    for(const line of eventsOf(dir,phase,games).split('\r\n').slice(1,-1)){
      const [,no,kind]=/^"(\d+)","[^"]*","[^"]*","([^"]*)",/.exec(line)
      assert.ok(allowed.has(Number(no)))
      if(kind==='end')finished.add(Number(no))
    }
    assert.equal(finished.size,count)
  }
  console.log(seats.length+' personal event lists, '+count+' games each')
}

// Measure the same last-game request through both loopback servers. Exclude
// server startup and the first request, which can parse or cache the index.
async function checkViewer(dir,state,{phase,rows,scores}){
  const old=await reference(mkdtempSync(join(dir,'viewer-')),'cup-view.mjs')
  const expected=new Map()
  for(const [name,open]of [['original',old.watchCup],['current',watchCup]]){
    const app=await open(dir,state)
    try{
      const get=async path=>{
        const res=await fetch(app.origin+'/'+phase+'/'+path)
        assert.equal(res.status,200)
        return res
      }
      const bytes=await (await get('index?view=board')).text()
      const data=JSON.parse(bytes)
      assert.equal(data.rows.length,rows.length)
      assert.deepEqual(data.scores.board,scores.board)
      assert.deepEqual(data.scores.maps,scores.maps)
      const ms=[]
      for(const no of [1,12,13,...Array(5).fill(rows.length)]){
        const start=performance.now()
        const result=await (await get('timeline/'+no)).json()
        const elapsed=performance.now()-start
        assert.equal(result.no,no)
        if(!expected.has(no))expected.set(no,result)
        else assert.deepEqual(result,expected.get(no))
        if(no===rows.length)ms.push(elapsed)
      }
      console.log(name,Buffer.byteLength(bytes)+' board bytes, last timeline median',ms.sort((a,b)=>a-b)[2].toFixed(2)+' ms')
    }finally{await app.close()}
  }
}

async function cup(dir,n=4,override,phase='first'){
  const {jobs,verifyJobs}=hostPlan(n,override)
  const full=n!==4,games=totals(n)[phase]
  const scripts=full?Object.values(leaguePilots(n)).flat():['gull','bell','wick','post'].map(builtinPilot)
  const config=policy(n),key=(phase==='first'?'42':'43').repeat(32)
  const judge={...await frozenBuild(),runtime:'Node '+process.version+' / '+process.platform+' / '+process.arch}
  const accelerated={...judge,runner:(await candidate()).id}
  const cases=[]
  if(!full){
    const original=await reference(dir,'cup-round.mjs')
    cases.push(['original',original.runCupStage,judge,4],['wasm-4',runCupStage,accelerated,4],
      ['js-auto',runCupStage,judge,jobs])
  }
  cases.push([override?'wasm-fixed':'wasm-auto',runCupStage,accelerated,jobs])
  console.log(n+' seats, '+games+' games, '+(full?'full '+phase+' stage':'original '+base))
  let baseline,expected
  for(const [name,run,engine,count]of cases){
    const state={name:'speed',config,session:'42'.repeat(8),judge:engine,kitHash:'e'.repeat(64),jobs:count,verifyJobs,
      keys:{[phase]:key},commitments:{[phase]:commitment(config,phase,key)},reports:{}}
    const work=join(dir,name)
    const meet={state,dir:work,ready:()=>config.seats,copy:id=>scripts[config.seats.indexOf(id)],log:()=>{}}
    for(const verify of full||name==='wasm-auto'?[false,true]:[false]){
      const threads=verify?verifyJobs:count
      let peak=process.memoryUsage.rss()
      const sample=setInterval(()=>{peak=Math.max(peak,process.memoryUsage.rss())},50)
      const start=performance.now()
      function progress({done,total}){
        if(full&&done%480===0)console.log(verify?'verify':name,done+'/'+total,((performance.now()-start)/1000).toFixed(2)+' s')
      }
      const index=await run(meet,phase,{jobs:full?undefined:threads,verify,progress}).finally(()=>clearInterval(sample))
      const secs=(performance.now()-start)/1000
      baseline??=secs
      // The long soak uses the production verifier for both sets of films,
      // the tables and the index. Only the cross-version test needs to
      // strip the new build marker and re-hash normalised files.
      if(n===16)checkTwins(index)
      const digest=full?hash(JSON.stringify(index)):compare(work,index)
      expected??=digest
      assert.equal(digest,expected)
      const ticks=index.rows.reduce((n,r)=>n+r.tick,0)
      assert.equal(index.rows.length,games)
      console.log(verify?'verify':name,Math.min(threads,availableParallelism())+' workers',secs.toFixed(3)+' s',
        ticks+' ticks',(games/secs).toFixed(2)+' games/s',verify||full?'':(baseline/secs).toFixed(2)+'x',
        Math.ceil(peak/1048576)+' MiB sampled peak RSS',digest)
      if(full&&!verify){
        const render=performance.now(),page=cupScores(index)
        writeFileSync(join(work,'scores.html'),page)
        console.log('score page', (performance.now()-render).toFixed(1)+' ms',Buffer.byteLength(page)+' bytes')
        assert.ok(page.includes(n+' 席　'+games+' 局'))
        rmSync(join(work,'scores.html'))
        const files=readdirSync(work,{recursive:true,withFileTypes:true}).filter(f=>f.isFile())
        const bytes=files.reduce((n,f)=>n+statSync(join(f.parentPath,f.name)).size,0)
        console.log(files.length+' files',bytes+' bytes',n===16?'8 pairs tied on overall and every map':'')
      }
      if(full&&verify)checkPersonal(work,index)
      if(full&&verify&&viewer)await checkViewer(work,state,index)
    }
    rmSync(work,{recursive:true,maxRetries:3})
  }
}

const cache=join(root,'.cache')
mkdirSync(cache,{recursive:true})
const dir=mkdtempSync(join(cache,'bench-'))
try{
  console.log(process.version,process.platform,cpus()[0].model,availableParallelism(),'logical CPUs')
  if(!args.length||args.includes('--lab')||args.includes('--native'))await lab(dir)
  if(args.includes('--cup'))await cup(dir)
  if(league)await cup(dir,league==='--league=8'?8:16,workers,final?'final':'first')
}finally{rmSync(dir,{recursive:true,force:true,maxRetries:3})}
