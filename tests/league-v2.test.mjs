import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {league} from '../tools/league.mjs'
import {batchElo} from '../tools/league-rating.mjs'
import {formatPilotFile} from '../src/pilotFile.ts'

const source=(body,jet='falcon')=>formatPilotFile({callsign:'同名',author:'测试',jet,gun:'classic',pack:'MMMMSSLB',engine:'0.31.1'},
  'function pilot(){'+body+'}')
async function temp(t){
  await mkdir('.cache',{recursive:true})
  const dir=await mkdtemp('.cache/test-cup-')
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return dir
}
const load=async path=>JSON.parse(await readFile(path,'utf8'))

test('同一批换座结果与结算顺序无关，重复开局合并计算区间',()=>{
  const games=[{versions:['a','b'],map:'city',seed:1,wins:[2,0],draws:0},
    {versions:['b','c'],map:'city',seed:2,wins:[2,0],draws:0},
    {versions:['a','c'],map:'city',seed:1,wins:[1,0],draws:1}]
  const score=games=>{
    const table=['a','b','c'].map(sha256=>({sha256,elo:1500}))
    batchElo(table,games)
    return table
  }
  const table=score(games)
  assert.deepEqual(score(games.toReversed()),table)
  assert.deepEqual(table.map(p=>p.elo),[1524,1500,1476])
  assert.deepEqual(table.map(p=>p.openings),[1,2,2])
  assert.ok(table[0].eloPlusMinus95>table[1].eloPlusMinus95)
  assert.match(table[0].rating,/1524 ± /)
})

test('体检用两个固定开局各试 200 次决策，公开整局超支',async t=>{
  const file=join(await temp(t),'test.pilot.js')
  await writeFile(file,source('return {}'))
  const args=['--preflight',file]
  const ok=await league(args)
  assert.ok(ok.ok)
  assert.deepEqual(ok.trials.map(g=>[g.seed,g.slot,g.decisions]),[[11011,0,200],[17171,1,200]])
  const bad=await league([...args,'--match-budget=1'])
  assert.equal(bad.ok,false)
  assert.deepEqual(bad.trials.map(g=>g.events[0].type),['match_cpu_limit','match_cpu_limit'])
})

test('同名多版本按哈希分开，换一席保留原开局、装备、预算和另一席的版本',async t=>{
  const dir=await temp(t)
  const a=join(dir,'a.pilot.js'),b=join(dir,'b.pilot.js'),c=join(dir,'c.pilot.js')
  await writeFile(a,source('return {up:-1,lowAssist:false}'))
  await writeFile(b,source('return {up:-.9,lowAssist:false}'))
  const report=await league([dir,'--maps=city','--seeds=42','--budget=11','--match-budget=70','--out='+join(dir,'cup')])
  assert.equal(report.standings.length,2)
  const [one,two]=report.pairs[0].versions
  assert.notEqual(one,two)
  const old=join(dir,'cup','0001.sortie.json'),out=join(dir,'again')
  const original=await load(old)
  const base=[dir,'--rematch='+old]
  await rm(a)
  await assert.rejects(league(base),/缺少原席位版本 blue/)
  await writeFile(c,source('return {}','raven'))
  const args=[...base,'--blue='+c,'--out='+out,'--snapshots']
  await assert.rejects(league(args),/原机型/)
  await assert.rejects(league([...args,'--budget=2']),/原局开局/)
  await writeFile(c,source('throw Error("退场")'))
  const again=await league(args)
  assert.equal(again.mode,'rematch')
  assert.equal(again.game.outcomes.faultEvents,1)
  assert.equal(again.game.events[0].type,'crash')
  assert.deepEqual(again.before,original.pilots)
  assert.notEqual(again.after[0].sha256,one)
  assert.equal(again.after[1].sha256,two)
  const saved=await load(join(out,again.game.file))
  assert.deepEqual(saved.pilots,again.after)
  assert.equal(saved.runtime,again.runtime)
  assert.ok(saved.checks[0].snapshot)
  for(const key of ['setup','interruptLimit','matchInterruptLimit'])
    assert.deepEqual(saved[key],original[key])
  assert.deepEqual(await load(old),original)
  original.checks[0].hash='0'.repeat(64)
  await writeFile(old,JSON.stringify(original))
  await assert.rejects(league(args),/首次校验失败/)
})
