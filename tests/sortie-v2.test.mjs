import test from 'node:test'
import assert from 'node:assert/strict'
import {recordSortie,replaySortie,snapshotAtOrBefore} from '../src/sortie.ts'
import {formatPilotFile,sha256} from '../src/pilotFile.ts'
import {BRAIN} from '../src/core.ts'

const file=body=>formatPilotFile({callsign:'测试',author:'本地',jet:'falcon',gun:'classic',pack:'MMMMSSLB',engine:'0.31.1'},
  'function pilot(){'+body+'}')
const setup={map:'coast',seed:0}
const copy=o=>JSON.parse(JSON.stringify(o))

test('错误、非法动作、超长输出与内存耗尽只公开故障类别，双方可分别退场',async()=>{
  for(const [a,b,x,y] of [
    ['throw Error("秘密")','return {up:"非法"}','crash','invalid'],
    ['return {text:"a".repeat(2000)}','new ArrayBuffer(16000000)','output_limit','oom']
  ]){
    const {sortie,state}=await recordSortie({...setup,blue:file(a),red:file(b)})
    assert.deepEqual(sortie.events,[{tick:0,slot:0,type:x,phase:'tick'},{tick:0,slot:1,type:y,phase:'tick'}])
    assert.ok(!JSON.stringify(sortie).includes('秘密'))
    assert.ok(sortie.actions.every(pair=>pair.every(a=>!Object.keys(a).length)))
    assert.deepEqual(await replaySortie(copy(sortie)),state)
    assert.equal(await snapshotAtOrBefore(sortie,0),undefined)
  }
})

test('总量故障与终局摘要回读，完整快照可独立预览，篡改会被发现',async()=>{
  let frame
  const {sortie,state}=await recordSortie({...setup,interruptLimit:10,matchInterruptLimit:8,snapshots:true,
    blue:file('let x=0;for(let i=0;i<23500;i++)x+=i;return {up:x%2}'),red:'hunter'},
    s=>{if(s.tick===600)frame=structuredClone(s)})
  assert.equal(sortie.format,2)
  assert.deepEqual(sortie.events,[{type:'match_cpu_limit',phase:'tick',unit:'interrupts',interrupts:8,limit:8,slot:0,tick:BRAIN}])
  assert.deepEqual(sortie.actions[0][0],{up:0})
  assert.deepEqual(sortie.actions[1][0],{})
  assert.deepEqual(sortie.result.life,state.p.map(p=>p.life))
  assert.equal(sortie.result.stateHash,sortie.checks.at(-1).hash)
  assert.ok(sortie.checks.every(c=>c.snapshot?.tick===c.tick))
  const saved=copy(sortie)
  assert.deepEqual(await replaySortie(saved),state)
  assert.equal(await snapshotAtOrBefore(saved,599),undefined)
  const preview=await snapshotAtOrBefore(saved,607)
  assert.deepEqual(preview,frame)
  preview.p[0].life=5
  assert.deepEqual(await snapshotAtOrBefore(saved,600),frame)
  assert.deepEqual(await snapshotAtOrBefore(saved,state.tick),state)
  for(const change of [
    s=>s.result.life[0]++,s=>s.result.stateHash='0'.repeat(64),s=>s.matchInterruptLimit++,
    s=>s.runtime='unknown',s=>s.events[0].tick=0,s=>s.events[0].interrupts--,s=>s.events[0].type='invalid',
    s=>s.actions[2][0]={up:1},s=>delete s.matchInterruptLimit
  ]){
    const bad=copy(saved)
    change(bad)
    await assert.rejects(replaySortie(bad))
  }
  saved.checks[0].snapshot.p[1].life++
  await assert.rejects(snapshotAtOrBefore(saved,607),/快照/)
  await assert.rejects(replaySortie(saved),/快照/)
})

test('旧格式仍采用原来的单预算输入哈希，无快照也能重播',async()=>{
  const {sortie,state}=await recordSortie({...setup,blue:file('return {up:-1,lowAssist:false}'),red:'hunter'})
  const v1=copy(sortie)
  v1.format=1
  delete v1.matchInterruptLimit
  delete v1.result.life
  delete v1.result.stateHash
  let from=0
  for(const c of v1.checks){
    c.inputHash=await sha256(JSON.stringify([v1.setup,v1.pilots,v1.interruptLimit,
      v1.actions.slice(from/BRAIN,Math.ceil(c.tick/BRAIN)),[]]))
    from=c.tick
  }
  assert.deepEqual(await replaySortie(v1),state)
  await assert.rejects(replaySortie({...v1,matchInterruptLimit:1}),/预算/)
})
