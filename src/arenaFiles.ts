import {type Kit,type Setup} from './catalog.ts'
import {clone,type Match,type Slot} from './core.ts'
import {packed,primaryIds} from './payload.ts'
import {formatPilotFile,parsePilotFile} from './pilotFile.ts'
import {replaySortie,sortieEngine,type Sortie} from './sortieReplay.ts'

export type Archive={frames:Match[],sortie:Sortie}
type Workshop={
  slot:()=>Slot,draft:()=>string,load:(source:string)=>void,setup:()=>Setup,
  status:(message:string)=>void,open:(archive:Archive)=>void,active:()=>boolean
}
const hasHeader=(code:string)=>/^\s*\/\*\s*@aerial-pilot\b/.test(code)
async function pilot(source:string){
  const file=await parsePilotFile(source)
  if(file.engine!==sortieEngine.version)throw Error('飞行员需要版本 '+file.engine)
  return file
}

// Only installed for ?arena=1. Imported code is a draft until the existing
// worker-based flight check succeeds. No source is loaded from a replay.
export function arenaFiles(ui:Workshop){
  const tabs=document.querySelector('#workshop .tabs')!
  const kits:(Kit|undefined)[]=[]
  function button(title:string,run:(text:string,id:Slot)=>Promise<void>,accept?:string){
    const el=document.createElement('button')
    el.textContent=title
    tabs.insertBefore(el,document.getElementById('example'))
    const input=document.createElement('input')
    input.type='file';input.hidden=true
    if(accept){
      input.accept=accept;input.setAttribute('aria-label',title)
      el.after(input)
    }
    const execute=async()=>{
      try{
        el.disabled=true
        const id=ui.slot(),file=input.files?.[0]
        if(!accept)return await run(ui.draft(),id)
        if(!file)return
        if(file.size>(accept==='.js'?131072:8*1024*1024))throw Error('文件过大')
        const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer())
        if(ui.active()&&id===ui.slot())await run(text,id)
      }catch(e){ui.status(e instanceof Error?e.message:String(e))}
      finally{input.value='';el.disabled=false}
    }
    input.onchange=execute
    el.onclick=()=>accept?input.click():execute()
  }
  button('导入飞行员',async(text,id)=>{
    const p=await pilot(text)
    if(!ui.active()||id!==ui.slot())return
    ui.load(text)
    ui.status(p.callsign+' · '+p.jet+' / '+p.gun+' / '+p.pack+' · 草稿未保存')
  },'.js')
  button('导出飞行员',async(source,id)=>{
    if(!hasHeader(source)){
      const callsign=prompt('呼号',id?'程序 B':'程序 A')?.trim()
      if(!callsign)return
      const author=prompt('作者')?.trim()
      if(!author)return
      const kit=ui.setup()[id?'red':'blue']
      const gun=primaryIds.find(g=>g===kit.gun)
      if(!kit.pack||!gun)throw Error('请先选择八格整备')
      source=formatPilotFile({callsign,author,jet:kit.jet,gun,pack:kit.pack,engine:sortieEngine.version},source)
    }
    const p=await pilot(source)
    const link=document.createElement('a')
    link.href=URL.createObjectURL(new Blob([source],{type:'text/javascript;charset=utf-8'}))
    link.download=p.callsign.replace(/[^\p{L}\p{N}_-]/gu,'_').slice(0,48)+'.pilot.js'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),1000)
    ui.status('已导出 '+p.callsign+' · SHA-256 '+p.sha256.slice(0,12)+'…')
  })
  button('打开录像',async text=>{
    ui.status('正在重算并核对录像…')
    const sortie:Sortie=JSON.parse(text.replace(/^\uFEFF/,''))
    const frames:Match[]=[]
    await replaySortie(sortie,s=>frames.push(clone(s)))
    if(ui.active())ui.open({sortie,frames})
  },'.json')
  return {
    async trial(source:string,i:Slot){
      const config=ui.setup()
      const p=hasHeader(source)?await pilot(source):undefined
      kits[i]=p?packed({jet:p.jet,gun:p.gun,missile:'standard'},p.pack):undefined
      if(kits[i])config[i?'red':'blue']=kits[i]
      return config
    },
    setup(challenge?:Slot){
      const config=ui.setup()
      if(challenge===undefined&&kits[0])config.blue=kits[0]
      config.red=kits[challenge??1]??config.red
      return config
    }
  }
}
