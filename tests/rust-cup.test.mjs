import test from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,readFileSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {register} from '../src/contest.ts'
import {recordContest,encodeSortie,decodeSortie,reviewSortie} from '../src/sortie.ts'
import {candidate,openRunner} from '../tools/engine/runner.mjs'
import {frozenBuild} from '../tools/frozen-351.mjs'
import {builtinPilot} from '../tools/builtin-pilot.mjs'
import {policy,commitment,plan} from '../tools/duet/cup-policy.mjs'
import {runCupStage,eventsOf} from '../tools/duet/cup-round.mjs'
import {watchCup} from '../tools/duet/cup-view.mjs'
import {checkHostJobs,hostCapacity,hostPlan} from '../tools/duet/concurrency.mjs'
import {analyse,recordGame,publicTape,gameReport} from '../tools/invite/review.mjs'
import {privateFile,publicFile} from '../tools/invite/io.mjs'
import {timeline} from '../tools/invite/timeline.mjs'
import {sha} from '../tools/invite/draw.mjs'

const key='42'.repeat(32),phase='first'
const original={...await frozenBuild(),runtime:'Node '+process.version}
const judge={...original,runner:(await candidate()).id}
const specimen=readFileSync(new URL('../tools/invite/kit/template.pilot.js',import.meta.url),'utf8')
const file=body=>specimen.replace('return {thrust:0.35,level:true}',body)
const good=builtinPilot('gull'),bad=file('throw Error("private diagnostic")')
const delayed=file('if((globalThis.i=(globalThis.i||0)+1)>10)throw Error("private diagnostic");return {}')

test('主办台按赛程、可用内存和核心数分配线程，手动并行数可到 32',()=>{
  const GiB=2**30
  assert.equal(hostCapacity(4,32,16*GiB),20)
  assert.equal(hostCapacity(8,32,16*GiB),31)
  assert.equal(hostCapacity(16,64,32*GiB),32)
  assert.equal(hostCapacity(16,32,3*GiB),8)
  assert.equal(hostCapacity(16,8,16*GiB),7)
  assert.equal(hostCapacity(16,1,0),1)
  const automatic=hostPlan(16)
  assert.equal(automatic.verifyJobs,Math.min(20,automatic.jobs))
  assert.deepEqual(hostPlan(16,31),{jobs:31,verifyJobs:31})
  for(const n of [1,16,24,31,32])assert.equal(checkHostJobs(n),n)
  for(const n of [0,33,1.5,NaN,'4'])assert.throws(()=>checkHostJobs(n),/并行数/)
})

test('只使用主办工具内置的推演器，旧场沿用原规则，新场拒绝版本漂移',async()=>{
  assert.equal(await openRunner(undefined),null)
  await assert.rejects(openRunner('rust-wasm-1/'+'0'.repeat(64)),/本场推演内核不同/)
  const runner=await openRunner(judge.runner)
  try{
    assert.equal(sha(readFileSync(runner.file)),judge.runner.split('/')[1])
    assert.equal(createRequire(import.meta.url)(runner.file).backend,'wasm')
  }finally{runner.close()}
  assert.equal(existsSync(runner.file),false)
})

test('实战、整秒异常、同时判负和超额时，动作、额度、战报及录像与原裁判逐字节相同',async t=>{
  const runner=await openRunner(judge.runner)
  t.after(runner.close)
  const {runContest:run}=createRequire(import.meta.url)(runner.file)
  const game=plan(policy(2),phase,key)[0]
  for(const [a,b,expected]of [[good,builtinPilot('bell'),null],[delayed,good,60],[bad,bad,0],
    [file('for(;;){}'),good,0],[specimen+'\nthrow Error("private diagnostic")',good,0]]){
    const pair=await Promise.all([register(a),register(b)])
    const baseline=await recordContest(pair,game.map,game.draw,judge)
    const {record,report}=await recordGame(pair,game,judge,undefined,{run})
    assert.equal(sha(await encodeSortie(record)),sha(await encodeSortie(baseline)))
    if(expected===null)assert.equal(record.decision.failures.length,0)
    else assert.equal(record.decision.score.tick,expected)
    assert.deepEqual(report,analyse(baseline,game))
    const live=gameReport(game)
    const text=await publicTape(record,game,'trial',judge,live.frame)
    assert.equal(text.includes('private diagnostic'),false)
    const copy=await decodeSortie(text,judge)
    assert.equal(reviewSortie(copy,judge,false).corrections,0)
    assert.deepEqual(live.finish(copy.decision),report)
  }
})

function fixture(t,engine){
  const dir=mkdtempSync(join(tmpdir(),'arena-round-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))
  const config={...policy(3),maps:['coast','fjord','city'],lanes:[1]}
  const sources={A:good,B:bad,C:delayed}
  const state={name:'test',config,session:'42'.repeat(8),judge:engine,kitHash:'e'.repeat(64),
    keys:{first:key},commitments:{first:commitment(config,phase,key)},reports:{}}
  return {state,dir,ready:()=>config.seats,copy:id=>sources[id],log:()=>{}}
}

test('乱序完赛仍按原赛程出榜，末块、断点续算、合并表和两份录像均可核验',async t=>{
  const meet=fixture(t,judge),{dir,state}=meet
  const run=options=>runCupStage(meet,phase,options)
  state.jobs=3
  state.verifyJobs=0
  const ranked=await run()
  const verify=()=>run({verify:true})
  await assert.rejects(verify(),/并行数/)
  state.verifyJobs=2
  const rows=ranked.rows
  assert.equal(rows.length,18)
  assert.deepEqual(rows.map(r=>r.no),Array.from({length:18},(_,i)=>i+1))
  assert.equal(state.reports.first.games,18)
  const dest=publicFile(dir,phase,'events.csv')
  const csv=readFileSync(dest,'utf8')
  assert.equal(eventsOf(dir,phase,rows),csv)
  assert.deepEqual([...new Set(eventsOf(dir,phase,[rows[11],rows[12]]).split('\r\n').slice(1,-1).map(r=>r.split('"')[1]))],['12','13'])
  rmSync(privateFile(dir,phase,'results','8.json'))
  assert.deepEqual(await run({jobs:2}),ranked)
  assert.deepEqual(await verify(),ranked)
  for(const [path,message] of [[dest,/合并事件表不符/],[publicFile(dir,phase,rows[0].path),/匿名录像校验失败/],
    [privateFile(dir,phase,'results','1.json.gz'),/主办录像校验失败/]]){
    const saved=readFileSync(path)
    writeFileSync(path,'changed')
    try{await assert.rejects(verify(),message)}
    finally{writeFileSync(path,saved)}
  }
  const previous=fixture(t,original)
  previous.state.jobs=1
  const legacy=await runCupStage(previous,phase)
  assert.deepEqual(await runCupStage(previous,phase,{verify:true}),legacy)
  assert.deepEqual(legacy.scores,ranked.scores)
  const summaries=list=>list.map(({sha256,...rest})=>rest)
  assert.deepEqual(summaries(legacy.rows),summaries(rows))
})

test('观众席轻量榜单与完整索引一致，战报只读对应的 12 局，兼容只有合并表的旧档',async t=>{
  const meet=fixture(t,judge),{dir,state}=meet
  const index=await runCupStage(meet,phase,{jobs:2})
  const changed={...state.reports.first,indexHash:'0'.repeat(64)}
  await assert.rejects(watchCup(dir,{...state,reports:{first:changed}}),/本轮索引与记录不符/)
  const viewer=await watchCup(dir,state)
  t.after(viewer.close)
  const get=path=>fetch(viewer.origin+'/'+phase+'/'+path)
  const read=async path=>{
    const response=await get(path)
    assert.equal(response.status,200)
    return response.json()
  }
  const full=await read('index'),board=await read('index?view=board')
  assert.deepEqual(full,JSON.parse(JSON.stringify(index)))
  assert.deepEqual(board.seats,full.seats)
  for(const k of ['board','maps','highlights'])assert.deepEqual(board.scores[k],full.scores[k])
  assert.equal(board.rows.length,18)
  assert.equal((await get('index/1?view=board')).status,404)
  assert.equal((await get('timeline/19')).status,404)
  for(const [i,{stats,...row}]of board.rows.entries()){
    const g=full.rows[i]
    assert.equal(row.no,i+1)
    for(const [key,value]of Object.entries(row))assert.deepEqual(value,g[key])
    assert.deepEqual(stats,g.stats.map(({ground,collision,blind,peakG})=>({ground,collision,blind,peakG})))
    assert.ok(!('usage' in row||'sha256' in row||'draw' in row))
  }
  const merged=publicFile(dir,phase,'events.csv'),saved=readFileSync(merged)
  const detail=no=>timeline(dir,phase,index.rows[no-1],index.kits)
  const expected=await Promise.all(index.rows.map(g=>detail(g.no)))
  rmSync(merged)
  for(const no of [1,12,13,18])assert.deepEqual(await read('timeline/'+no),expected[no-1])
  const last=publicFile(dir,phase,'events','13.csv')
  writeFileSync(last,'"14","0","0","end"\r\n')
  assert.equal((await get('timeline/13')).status,500)
  writeFileSync(merged,saved)
  rmSync(last)
  assert.deepEqual(await read('timeline/18'),expected[17])
})
