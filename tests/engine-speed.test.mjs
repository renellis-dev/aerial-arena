import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Worker} from 'node:worker_threads'
import {step,sense,BRAIN} from '../src/core.ts'
import {decodeAction} from '../src/programAction.ts'
import {arenaIds} from '../src/catalog.ts'
import {jetIds} from '../src/fleet.ts'
import {decodeSortie,reviewSortie} from '../src/sortie.ts'
import {ground,beacon,crossing,landscapes} from '../src/terrain.ts'
import {skyline,aboveSkyline} from '../tools/invite/trial-terrain.mjs'
import {artifacts} from '../tools/duet/pack.mjs'
import {train} from '../tools/invite/practice.mjs'
import * as original from '../tools/invite/physics.mjs'

const dir=mkdtempSync(join(tmpdir(),'aa-engine-'))
const bundle=await artifacts()
const file=join(dir,'physics.cjs'),worker=join(dir,'pilot-worker.cjs')
writeFileSync(file,bundle.info['physics.cjs'])
writeFileSync(worker,bundle.portable['Judge/pilot-worker.cjs'])
const lab=createRequire(import.meta.url)(file)
test.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}))

test('离线地形上界覆盖每种山形、格线、跨海桥和灯塔',()=>{
  for(const map of arenaIds){
    if(map==='city')continue // separate harbour intersection code
    const cells=skyline(map)
    function check(x,z){
      const h=ground(x,z,map)
      if(aboveSkyline(cells,x,h,z))assert.fail([map,x,h,z].join(' '))
    }
    for(const [x,z,w,d]of landscapes[map]){
      for(let i=-8;i<=8;i++)for(let j=-8;j<=8;j++)check(x+i*w/8,z+j*d/8)
    }
    for(let x=-8192;x<=8192;x+=128)for(let z=-8192;z<=8192;z+=128)check(x,z)
    assert.equal(aboveSkyline(cells,15000,5000,0),false)
  }
  const cells=skyline('coast')
  for(const x of crossing.towers)assert.equal(aboveSkyline(cells,x,crossing.top+5,crossing.z),false)
  assert.equal(aboveSkyline(cells,beacon.x,beacon.y+59,beacon.z),false)
})

function summary(initial,r){
  return {elapsed:(r.state.tick-initial.tick)/60,clearance:r.clearance,
    peakG:[0,1].map(i=>Math.max(...r.track.map(row=>Math.abs(row.planes[i].g)))),
    end:r.track.at(-1).planes,winner:r.state.winner,reason:r.state.reason,atTapeEnd:r.atTapeEnd}
}
test('选手包并行推演与逐条模拟一致，保持顺序、输入和提前结束，坏批次不会串入下一批',async t=>{
  const pool=lab.createPool(3)
  t.after(()=>pool.close())
  assert.throws(()=>lab.createPool(0))
  const tasks=arenaIds.flatMap((map,i)=>[1,2,3,4].map(lane=>{
    const options={map,seed:i*17+lane,lane,blue:{jet:jetIds[i%jetIds.length]}}
    const plan=[{steps:12,blue:{pointer:{right:0,up:.22},thrust:.7},red:{level:true}},
      {steps:8,blue:{right:-.5,up:.1,flaps:true},red:{manual:true,up:-.55}}]
    return lane%2?{options,plan}:{initial:original.start(options),plan}
  }))
  tasks.push({initial:lab.place(lab.start(),0,{x:0,z:0,y:1}),plan:[{steps:10}]})
  const before=structuredClone(tasks)
  const pending=pool.run(tasks)
  await assert.rejects(pool.run(tasks),/等待/)
  const actual=await pending
  assert.deepEqual(tasks,before)
  for(const [i,{options,initial=original.start(options),plan}]of tasks.entries()){
    assert.deepEqual(actual[i],original.branch(initial,plan))
    const s=original.fork(initial)
    for(const p of plan)for(let k=0;k<p.steps&&s.winner===null;k++){
      const input=[p.blue,p.red].map((a,id)=>decodeAction(JSON.stringify(a??{}),sense(s,id),true))
      for(let j=0;j<BRAIN;j++)step(s,input)
    }
    assert.deepEqual(actual[i].state,s)
    assert.deepEqual(lab.observe(s),original.observe(s))
  }
  assert.equal(actual.at(-1).state.tick,1)
  const bad={options:{},plan:[{steps:1,blue:{unknown:true}}]}
  await assert.rejects(pool.run([tasks[0],bad,tasks[1]]),/未知的操作字段/)
  const [one]=await pool.run([{...tasks[0],summary:true}])
  assert.deepEqual(one,summary(original.start(tasks[0].options),actual[0]))
  assert.deepEqual(await pool.run([]),[])
})

test('录像重试只复用未改变的原文，批量结果与逐条改飞相同，保留操作和空操作有区别',async()=>{
  const raw=bundle.info['examples/demo.sortie.json'],packet=JSON.parse(raw)
  const initial=lab.restore(raw,3),saved=structuredClone(initial)
  initial.p[0].life=0
  assert.deepEqual(lab.restore(raw,3),saved)
  const routes=[{name:'保留',plan:[{steps:12}]},{name:'替换',plan:[{steps:12,blue:{}}]}]
  for(const keepRecorded of [true,false]){
    const rows=await lab.compare({decision:3,routes,keepRecorded},raw)
    for(const [i,{name,plan}]of routes.entries()){
      const r=keepRecorded?original.retest(packet,3,plan):original.branch(saved,plan)
      assert.deepEqual(rows[i],{name,...summary(saved,r)})
    }
    assert.equal(rows[0].end[0].speed===rows[1].end[0].speed,!keepRecorded)
  }
  await assert.rejects(lab.compare({routes},''))
  lab.restore(packet,0)
  packet.record.checkpoints[0].p[0].life=0
  assert.throws(()=>lab.restore(packet),/校验/)
  assert.throws(()=>lab.restore(Buffer.from(JSON.stringify(packet))),/校验/)
  assert.deepEqual(lab.restore(raw,3),saved)
})

test('文件赛练习随帧统计和逐局回放完全一致，换边顺序、违规、匿名及录像校验不变',async t=>{
  const w=new Worker(worker,{workerData:{coaches:bundle.coachFiles}})
  t.after(()=>w.terminate())
  function run(payload){
    return new Promise((ok,bad)=>{
      function receive(m){
        if(m.beat)return
        w.off('message',receive);w.off('error',bad)
        if(m.error)bad(Error(m.error))
        else ok(m.data)
      }
      w.once('error',bad);w.on('message',receive)
      w.postMessage({op:'practice',payload})
    })
  }
  const {judge}=bundle
  const file=bundle.info['examples/template.pilot.js']
  const batches=[3,5].map((seed,i)=>({
    args:{file,vs:'v1-'+(i?'C':'B'),pairs:1,seed},judge,
    rival:file.replace('return {','if(view.time>='+(.2+i)+')throw Error("private");return {')
  }))
  const combined=await run({batches})
  assert.deepEqual(combined.batches,await Promise.all(batches.map(b=>train(b))))
  assert.equal((await run({batches:[batches[0],{...batches[1],rival:'bad'}]})).valid,false)
  for(const rival of [file.replace('0.35,level:true','1,up:-1,manual:true'),
    file.replace('return {','if(view.time>=1)throw Error("private fault");return {')]){
    const args={file,map:'coast',vs:'v1-B',pairs:1,seed:91,trace:true}
    const live=await run({args,judge,rival})
    const taped={args:{...args,tapes:true},judge,rival}
    const replay=await run(taped)
    assert.deepEqual(live,{...replay,recordings:[]})
    assert.deepEqual(replay,await train(taped))
    assert.deepEqual(live.rows.map(r=>r.me),[0,1])
    assert.ok(!JSON.stringify(replay).includes('private fault'))
    for(const raw of replay.recordings)assert.equal(reviewSortie(await decodeSortie(raw,judge),judge,false).corrections,0)
  }
})
