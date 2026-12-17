// Node 24. Local, trusted entries only. No renderer, audio or browser storage.
import {mkdir,readdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {parseArgs} from 'node:util'
import * as local from './league-game.mjs'
import {arenaIds} from '../src/catalog.ts'
import {roster,pilotSource,rematch} from './league-entry.mjs'
import {batchElo} from './league-rating.mjs'
export {updateElo} from './league-rating.mjs'
import {validateBudget} from '../src/pilotFault.ts'
import {defaultMatchLimit,defaultInterruptLimit,sortieEngine} from '../src/sortie.ts'

const counters=()=>({contact:0,collisionEnd:0,timeLimit:0,quietEnd:0,timeoutEvents:0,faultEvents:0,matchLimitEvents:0})
export function schedule(size,maps,seeds){
  const pairs=[]
  for(let a=0;a<size;a++)for(let b=a+1;b<size;b++){
    const i=pairs.length
    pairs.push({a,b,map:maps[i%maps.length],seed:seeds[i%seeds.length]})
  }
  return pairs
}

async function output(dir){
  await mkdir(dir,{recursive:true})
  if((await readdir(dir)).length)throw Error('输出目录须为空，以免覆盖录像 '+dir)
}
async function play(runner,out,file,options){
  const path=join(out,file)
  await writeFile(path,await runner.record({...options,runtime:runner.runtime}),{flag:'wx'})
  return {file,...await runner.verify(await readFile(path,'utf8'))}
}
async function save(out,report){
  await writeFile(join(out,'league.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  return report
}

export async function league(argv,runner=local){
  const {values,positionals}=parseArgs({args:argv,allowPositionals:true,options:{
    maps:{type:'string'},seeds:{type:'string'},builtin:{type:'string'},
    out:{type:'string',default:'.cache/league'},budget:{type:'string'},'match-budget':{type:'string'},
    snapshots:{type:'boolean'},preflight:{type:'boolean'},rematch:{type:'string'},blue:{type:'string'},red:{type:'string'}
  }})
  if(positionals.length!==1)throw Error('需要选手目录或 --preflight 飞行员文件，详见 docs/ARENA-PROTOTYPE.md')
  const [dir]=positionals,{out,snapshots=false}=values
  const competition={engine:sortieEngine,runtime:runner.runtime}
  if(values.rematch!==undefined){
    if(['maps','seeds','builtin','budget','match-budget','preflight'].some(k=>values[k]!==undefined))
      throw Error('复赛沿用原局开局和预算，不可混用赛程参数')
    const {options,...audit}=await rematch(dir,values,runner)
    await output(out)
    const game=await play(runner,out,'0001.sortie.json',options)
    return save(out,{...competition,mode:'rematch',...audit,game})
  }
  if(values.blue!==undefined||values.red!==undefined)throw Error('替换程序需要 --rematch')
  const interruptLimit=Number(values.budget??defaultInterruptLimit)
  const matchInterruptLimit=Number(values['match-budget']??defaultMatchLimit)
  validateBudget(interruptLimit,matchInterruptLimit)
  const limits={interruptLimit,matchInterruptLimit}
  if(values.preflight){
    if(values.maps||values.seeds||values.builtin||snapshots)throw Error('体检使用固定开局和对手')
    const result=await runner.preflight(await pilotSource(dir),limits)
    return {...competition,mode:'preflight',...limits,...result}
  }
  const maps=values.maps?.split(',')??arenaIds,raw=values.seeds?.split(',')
  if(!maps.every(id=>arenaIds.includes(id)))throw Error('地图列表无效')
  if(raw&&!raw.every(v=>/^-?\d+$/.test(v)&&Number.isSafeInteger(Number(v))))throw Error('开局列表无效')
  const players=await roster(dir,values.builtin?.split(','))
  if(players.length<2)throw Error('至少需要两名选手')
  const standings=players.map(({ref,kit})=>({...ref,kit,elo:1500,wins:0,draws:0,losses:0}))
  const seeds=raw?.map(Number)??Array.from({length:players.length*(players.length-1)/2},(_,i)=>i)
  const outcomes=counters(),pairs=[]
  await output(out)
  let rounds=0
  for(const {a,b,map,seed} of schedule(players.length,maps,seeds)){
    const left=standings[a],right=standings[b]
    const pair={players:[left.callsign,right.callsign],versions:[left.sha256,right.sha256],map,seed,wins:[0,0],draws:0,outcomes:counters(),games:[]}
    for(const swap of [0,1]){
      const seats=swap?[b,a]:[a,b]
      const file=String(++rounds).padStart(4,'0')+'.sortie.json'
      const [blue,red]=seats.map(i=>players[i].source)
      const game=await play(runner,out,file,{map,seed,blue,red,...limits,snapshots})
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
    pairs.push(pair)
  }
  batchElo(standings,pairs)
  return save(out,{...competition,...limits,rounds,outcomes,standings,pairs})
}

if(import.meta.main){
  try{
    const report=await league(process.argv.slice(2))
    console.log(JSON.stringify(report,null,2))
    if(report.ok===false)process.exitCode=1
  }
  catch(e){console.error(e.message);process.exitCode=1}
}
