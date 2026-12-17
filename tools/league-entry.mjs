import {readFile,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {contestant} from '../src/sortie.ts'
import {flyingStyles} from '../src/pilotProfile.ts'

export async function pilotSource(path){
  const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await readFile(path))
  if(Object.hasOwn(flyingStyles,source))throw Error('需要飞行员注释头 '+path)
  return source
}

export async function roster(dir,builtin=[]){
  const players=[]
  for(const name of (await readdir(dir)).filter(f=>f.endsWith('.pilot.js')).sort()){
    try{players.push(await contestant(await pilotSource(join(dir,name))))}
    catch(e){throw Error(name+' · '+e.message)}
  }
  for(const id of builtin){
    if(!Object.hasOwn(flyingStyles,id))throw Error('未知内置飞行员 '+id)
    players.push(await contestant(id))
  }
  if(new Set(players.map(p=>p.ref.sha256)).size!==players.length)throw Error('选手版本重复')
  return players
}

// Keep original sides, opening, equipment, per-call and whole-match limits.
// Only an explicit replacement can change the program in a given seat.
export async function rematch(dir,values,runner){
  const json=await readFile(values.rematch,'utf8')
  const original=await runner.verify(json)
  const {setup,pilots,interruptLimit,matchInterruptLimit}=JSON.parse(json)
  const pool=await roster(dir)
  const next=[]
  for(const [i,side] of ['blue','red'].entries()){
    const ref=pilots[i],path=values[side]
    const entry=path?await contestant(await pilotSource(path)):
      ref.builtin?await contestant(ref.builtin):pool.find(p=>p.ref.sha256===ref.sha256)
    if(!entry||!path&&entry.ref.sha256!==ref.sha256)throw Error('缺少原席位版本 '+side+' '+ref.sha256)
    if(['jet','gun','missile','pack'].some(k=>entry.kit[k]!==setup[side][k]))
      throw Error('复赛必须保留原机型和整备 '+side)
    next.push(entry)
  }
  const options={map:setup.map,seed:setup.seed,blue:next[0].source,red:next[1].source,
    interruptLimit,matchInterruptLimit:matchInterruptLimit??Number.MAX_SAFE_INTEGER,snapshots:values.snapshots}
  return {options,original,before:pilots,after:next.map(p=>p.ref)}
}
