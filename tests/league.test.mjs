import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {league,schedule,updateElo} from '../tools/league.mjs'
import {formatPilotFile} from '../src/pilotFile.ts'

test('五名选手十组不重样，每组两席共用开局，Elo 对换座次不敏感',()=>{
  const pairs=schedule(5,['coast','city'],[0,1,2,3])
  assert.equal(pairs.length,10)
  assert.equal(new Set(pairs.map(p=>p.a+'~'+p.b)).size,10)
  assert.ok(pairs.every(({a,b,map,seed},i)=>a<b&&seed===i%4&&map===(i%2?'city':'coast')))
  const a={elo:1500},b={elo:1500}
  updateElo(a,b,.5)
  assert.equal(a.elo,1500)
  updateElo(a,b,1)
  assert.deepEqual([a.elo,b.elo],[1516,1484])
})

test('读目录、换装换座、核算比分与落盘重播，避免覆盖已有录像',async t=>{
  await mkdir('.cache',{recursive:true})
  const dir=await mkdtemp('.cache/test-league-')
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const out=join(dir,'out')
  const source=formatPilotFile({callsign:'旅人',author:'测试',jet:'wisp',gun:'stream',pack:'PPSS',engine:'0.31.1'},
    'function pilot(){return {up:-1,lowAssist:false}}')
  await writeFile(join(dir,'one.pilot.js'),source)
  await writeFile(join(dir,'ignore.js'),'throw Error()')
  const args=[dir,'--builtin=ace','--out='+out,'--maps=city','--seeds=42']
  const result=await league(args)
  assert.deepEqual(result,JSON.parse(await readFile(join(out,'league.json'))))
  const {games,wins,draws}=result.pairs[0]
  assert.equal(result.rounds,2)
  assert.equal(games.length,2)
  assert.equal(wins[0]+wins[1]+draws,2)
  for(const [i,game] of games.entries()){
    const replay=JSON.parse(await readFile(join(out,game.file)))
    const seat=i?'red':'blue'
    assert.equal(replay.pilots[i].callsign,'旅人')
    assert.equal(replay.setup.seed,42)
    assert.equal(replay.setup.map,'city')
    assert.equal(replay.setup[seat].jet,'wisp')
    assert.equal(replay.setup[seat].pack,'PPSS----')
    assert.equal(replay.setup[seat].gun,'stream')
    assert.equal(replay.setup[i?'blue':'red'].jet,'falcon')
  }
  assert.equal(result.standings.find(p=>p.callsign==='旅人').wins,games.filter((g,i)=>g.winner===i).length)
  await assert.rejects(league(args),/覆盖/)
  await assert.rejects(league([dir]),/至少/)
  await assert.rejects(league([dir,'--builtin=ace,ace']),/重复/)
  await assert.rejects(league([dir,'--seeds=1,']),/开局/)
  await assert.rejects(league([dir,'--maps=invalid']),/地图/)
})
