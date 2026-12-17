import {jetIds,type Airframe} from './fleet.ts'
import {parsePack,primaryIds} from './payload.ts'

const fields=['callsign','author','jet','gun','pack','engine'] as const
export type PilotHeader={
  callsign:string,author:string,jet:Airframe,gun:typeof primaryIds[number],pack:string,engine:string
}
export type PilotFile=PilotHeader&{source:string,code:string,sha256:string}

export async function sha256(source:string){
  const bytes=new TextEncoder().encode(source)
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
}

function validate(values:Partial<Record<typeof fields[number],string>>):PilotHeader{
  for(const key of fields){
    const v=values[key]
    if(typeof v!=='string'||!v.trim()||v!==v.trim()||/[\p{Cc}\u2028\u2029]/u.test(v)||v.includes('*/'))
      throw Error('飞行员字段缺失或无效 '+key)
  }
  const {callsign,author,engine}=values as PilotHeader
  const jet=jetIds.find(id=>id===values.jet),gun=primaryIds.find(id=>id===values.gun)
  const pack=parsePack(values.pack)
  if(!jet)throw Error('未知机型 jet')
  if(!gun)throw Error('无效主武器 gun')
  if(!pack)throw Error('无效整备 pack')
  if(!/^\d+\.\d+\.\d+$/.test(engine))throw Error('无效版本 engine')
  return {callsign,author,jet,gun,pack,engine}
}

function checkSource(source:string,code:string){
  if(source.length>32768)throw Error('含注释头最多 32768 个字符')
  if(!code.trim()||/^\s*\/\*\s*@aerial-pilot\b/.test(code))throw Error('缺少程序或注释头重复')
}

export function formatPilotFile(header:PilotHeader,code:string){
  const meta=validate(header)
  const source=['/* @aerial-pilot',...fields.map(k=>k+': '+meta[k]),'*/',code].join('\n')
  checkSource(source,code)
  return source
}

// Hash the original UTF-8 file, including its header, BOM and line endings.
// Keep parsing separate from running user code.
export async function parsePilotFile(source:string):Promise<PilotFile>{
  const start=/^\uFEFF?\/\*[ \t]*@aerial-pilot[ \t]*\r?\n/.exec(source)
  const end=source.indexOf('*/')
  if(!start||end<0)throw Error('需要文件开头的 /* @aerial-pilot … */')
  const code=source.slice(end+2).replace(/^\r?\n/,'')
  checkSource(source,code)
  const values:Partial<Record<typeof fields[number],string>>={}
  for(const line of source.slice(start[0].length,end).split(/\r?\n/)){
    if(!line.trim())continue
    const colon=line.indexOf(':')
    const key=fields.find(k=>k===line.slice(0,colon).trim())
    if(colon<1||!key||Object.hasOwn(values,key))throw Error('未知或重复的飞行员字段 '+line.slice(0,40))
    values[key]=line.slice(colon+1).trim()
  }
  return {...validate(values),source,code,sha256:await sha256(source)}
}
