import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {recordSortie,replaySortie,forkSortie,sortieEngine} from '../src/sortie.ts'
import {formatPilotFile} from '../src/pilotFile.ts'
import {step,clone,BRAIN} from '../src/core.ts'
import {airframes} from '../src/airdata.ts'

const file=(callsign,code)=>formatPilotFile({callsign,author:'测试',jet:'falcon',gun:'classic',pack:'MMMMSSLB',engine:'0.31.1'},code)
const example=async id=>file(id,await readFile('examples/'+id+'.js','utf8'))
const options={map:'pillars',seed:10,blue:await example('pilot'),red:await example('rival')}
const {sortie,state}=await recordSortie(options)
const json=JSON.stringify(sortie)

test('两份示例真跑，JSON 往返后每个检查点及终局完全一致',async()=>{
  assert.equal(sortieEngine.version,JSON.parse(await readFile('package.json','utf8')).version)
  assert.deepEqual(sortie.engine,sortieEngine)
  assert.equal(sortie.actions.length,Math.ceil(state.tick/BRAIN))
  assert.equal(sortie.pilots[0].sha256,createHash('sha256').update(options.blue).digest('hex'))
  assert.equal(sortie.checks.at(-1).tick,state.tick)
  assert.equal(sortie.checks[0].tick,600)
  assert.equal(sortie.events.length,0)
  assert.ok(!json.includes('function pilot')&&!json.includes('"pointer"'))
  assert.ok(sortie.actions.some(([a])=>'cursorX' in a))
  assert.deepEqual(await replaySortie(JSON.parse(json)),state)
})

test('改写有记忆的程序不影响旧录像，重播不执行程序',async()=>{
  const config={map:'coast',seed:23,blue:'ace',red:file('有记忆','let n=0;function pilot(){return {up:++n%2,unknown:1}}')}
  const old=await recordSortie(config)
  config.red=file('有记忆','throw Error("不应执行")')
  const changed=await recordSortie(config)
  assert.deepEqual(changed.sortie.events,[{slot:1,tick:0,phase:'load',type:'crash'}])
  assert.ok(!JSON.stringify(changed.sortie).includes('不应执行'))
  assert.ok(changed.sortie.actions.every(([,red])=>!Object.keys(red).length))
  assert.ok(changed.sortie.actions.some(([blue])=>Object.keys(blue).length))
  assert.deepEqual(old.sortie.actions[0][1],{up:1})
  assert.deepEqual(old.sortie.actions[1][1],{up:0})
  assert.deepEqual(await replaySortie(JSON.parse(JSON.stringify(old.sortie))),old.state)
})

test('在第二段篡改一个动作，报告首个偏离的校验点，冗余动作也会被发现',async()=>{
  for(const change of [{up:-0.98765},{manual:false}]){
    const bad=JSON.parse(json)
    Object.assign(bad.actions[101][0],change)
    await assert.rejects(replaySortie(bad),/首次校验失败在帧 1200（上次边界 600）/)
  }
  const bad=JSON.parse(json)
  bad.checks.at(-1).hash='0'.repeat(64)
  await assert.rejects(replaySortie(bad),new RegExp('帧 '+state.tick))
})

test('拒绝错版本、删校验点、伪造结果、错误整备、非法动作和残缺的录像',async()=>{
  for(const mutate of [
    s=>s.engine.version='0.31.2',s=>s.engine.commit='other',s=>s.format++,
    s=>s.actions.pop(),s=>s.checks.shift(),s=>s.checks[1].tick++,
    s=>s.result.winner=2,s=>s.pilots[0].callsign='冒名',s=>s.setup.blue.pack='PPPP----',s=>s.actions[0][1].up='1'
  ]){
    const bad=JSON.parse(json)
    mutate(bad)
    await assert.rejects(replaySortie(bad),/录像/)
  }
  await assert.rejects(recordSortie({...options,blue:options.blue.replace('0.31.1','0.20.0')}),/版本/)
})

test('模拟 T 在非决策帧接管，继续飞行不改写原动作、库存与视野',async()=>{
  const input=JSON.parse(json),tick=607
  const branch=await forkSortie(input,tick)
  const copy=clone(branch)
  assert.equal(branch.tick,tick)
  for(let j=0;j<60;j++)step(branch,[{up:1,bankKey:-1},{}])
  assert.notEqual(branch.p[0].x,copy.p[0].x)
  assert.deepEqual(await forkSortie(input,tick),copy)
  assert.equal(JSON.stringify(input),json)
  assert.deepEqual(await replaySortie(input),state)
  await assert.rejects(forkSortie(input,state.tick),/终局前/)
})

test('内置记忆随动作保存，机体参数漂移会在第一个校验点被拦住',async()=>{
  const run=await recordSortie({map:'coast',seed:0,blue:'hunter',red:'ace'})
  assert.ok(run.sortie.actions.flat().some(a=>a.leg))
  const input=JSON.parse(JSON.stringify(run.sortie))
  assert.deepEqual(await replaySortie(input),run.state)
  const {thrust}=airframes.falcon
  try{
    airframes.falcon.thrust*=1.01
    await assert.rejects(replaySortie(input),/帧 600/)
  }finally{airframes.falcon.thrust=thrust}
})

test('加载和决策超时各只记一次，后续中立输入照常重播',async()=>{
  const blue=file('加载超时','while(true){}')
  const red=file('计算超时','function pilot(v){if(v.time>=.2)while(true){};return {up:0}}')
  const run=await recordSortie({map:'city',seed:7,blue,red,interruptLimit:2})
  assert.deepEqual(run.sortie.events,[
    {type:'timeout',phase:'load',tick:0,slot:0,unit:'interrupts',limit:12,interrupts:12},
    {type:'timeout',phase:'tick',tick:12,slot:1,unit:'interrupts',limit:2,interrupts:2}
  ])
  assert.deepEqual(run.sortie.actions[1],[{},{up:0}])
  assert.deepEqual(run.sortie.actions[2],[{},{}])
  assert.deepEqual(await replaySortie(run.sortie),run.state)
})
