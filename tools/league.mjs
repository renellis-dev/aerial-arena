// Node 24. Local, trusted entries only. No renderer, audio or browser storage.
import {mkdir,readdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import * as local from './league-game.mjs'
import {arenaIds} from '../src/catalog.ts'
import {flyingStyles} from '../src/pilotProfile.ts'
import {contestant,defaultInterruptLimit,sortieEngine} from '../src/sortie.ts'

const counters=()=>({contact:0,collisionEnd:0,timeLimit:0,quietEnd:0,timeoutEvents:0})
export function schedule(size,maps,seeds){
  const pairs=[]
  for(let a=0;a<size;a++)for(let b=a+1;b<size;b++){
    const i=pairs.length
    pairs.push({a,b,map:maps[i%maps.length],seed:seeds[i%seeds.length]})
  }
  return pairs
}

// Both seats face the same pre-pair ratings. One Elo update per two games.
export function updateElo(a,b,score){
  const change=32*(score-1/(1+10**((b.elo-a.elo)/400)))
  a.elo+=change;b.elo-=change
}

async function roster(dir,builtin){
  const players=[]
  for(const name of (await readdir(dir)).filter(f=>f.endsWith('.pilot.js')).sort()){
    const bytes=await readFile(join(dir,name))
    const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
    if(Object.hasOwn(flyingStyles,source))throw Error('需要飞行员注释头 '+name)
    try{players.push(await contestant(source))}
    catch(e){throw Error(name+' · '+e.message)}
  }
  for(const id of builtin){
    if(!Object.hasOwn(flyingStyles,id))throw Error('未知内置飞行员 '+id)
    players.push(await contestant(id))
  }
  if(players.length<2)throw Error('至少需要两名选手')
  if(new Set(players.map(p=>p.ref.callsign)).size!==players.length)throw Error('呼号重复，请另选呼号')
  return players
}

export async function league(argv,runner=local){
  const {values,positionals}=parseArgs({args:argv,allowPositionals:true,options:{
    maps:{type:'string',default:arenaIds.join(',')},seeds:{type:'string'},builtin:{type:'string'},
    out:{type:'string',default:'.cache/league'},budget:{type:'string',default:String(defaultInterruptLimit)}
  }})
  if(positionals.length!==1)throw Error('node tools/league.mjs 选手目录 [--builtin=rookie,hunter,ace] [--maps=coast,city] [--seeds=0,10] [--out=.cache/league] [--budget=50]')
  const {out}=values,maps=values.maps.split(','),raw=values.seeds?.split(',')
  if(!maps.every(id=>arenaIds.includes(id)))throw Error('地图列表无效')
  if(raw&&!raw.every(v=>/^-?\d+$/.test(v)&&Number.isSafeInteger(Number(v))))throw Error('开局列表无效')
  const interruptLimit=Number(values.budget)
  if(!Number.isInteger(interruptLimit)||interruptLimit<1||!Number.isSafeInteger(interruptLimit*6))throw Error('预算无效')
  const players=await roster(positionals[0],values.builtin?.split(',')??[])
  const standings=players.map(({ref,kit})=>({...ref,kit,elo:1500,wins:0,draws:0,losses:0}))
  const seeds=raw?.map(Number)??Array.from({length:players.length*(players.length-1)/2},(_,i)=>i)
  const outcomes=counters(),pairs=[]
  await mkdir(out,{recursive:true})
  if((await readdir(out)).length)throw Error('输出目录须为空，以免覆盖录像 '+out)
  let rounds=0
  for(const {a,b,map,seed} of schedule(players.length,maps,seeds)){
    const left=standings[a],right=standings[b]
    const pair={players:[left.callsign,right.callsign],map,seed,wins:[0,0],draws:0,outcomes:counters(),games:[]}
    for(const swap of [0,1]){
      const seats=swap?[b,a]:[a,b]
      const file=String(++rounds).padStart(4,'0')+'.sortie.json'
      const [blue,red]=seats.map(i=>players[i].source)
      const path=join(out,file)
      await writeFile(path,await runner.record({map,seed,blue,red,interruptLimit}),{flag:'wx'})
      // Only score a verified replay of the actual artifact.
      const game={file,...await runner.verify(await readFile(path,'utf8'))}
      pair.games.push(game)
      for(const key of Object.keys(outcomes)){
        outcomes[key]+=game.outcomes[key]
        pair.outcomes[key]+=game.outcomes[key]
      }
      if(game.winner===2){pair.draws++;left.draws++;right.draws++}
      else{
        pair.wins[game.winner^swap]++
        standings[seats[game.winner]].wins++
        standings[seats[1-game.winner]].losses++
      }
    }
    updateElo(left,right,(pair.wins[0]+pair.draws*.5)/2)
    pairs.push(pair)
  }
  standings.sort((a,b)=>b.elo-a.elo)
  for(const row of standings)row.elo=+row.elo.toFixed(2)
  const report={engine:sortieEngine,runtime:runner.runtime,interruptLimit,rounds,outcomes,standings,pairs}
  await writeFile(join(out,'league.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  return report
}

if(import.meta.main){
  try{console.log(JSON.stringify(await league(process.argv.slice(2)),null,2))}
  catch(e){console.error(e.message);process.exitCode=1}
}
