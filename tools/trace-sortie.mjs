// Diagnose simulation drift without running the pilots or changing the game.
// Usage: node tools/trace-sortie.mjs chromium game.sortie.json [ticks]
import {build} from 'esbuild'
import {SourceMap,createRequire} from 'node:module'
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {create,step,BRAIN} from '../src/core.ts'
import {replaySortie} from '../src/sortieReplay.ts'

const [type,file,count='600']=process.argv.slice(2)
if(!['chromium','firefox'].includes(type))throw Error('需要 chromium 或 firefox 和 Node 录像')
const game=JSON.parse(await readFile(file,'utf8'))
await replaySortie(game)
const end=Math.min(+count,game.result.tick)
if(!Number.isInteger(end)||end<1)throw Error('帧数无效')
const playwright=createRequire(resolve('.cache/browser/runner.cjs'))('playwright-core')

// Both environments run this harness. A private Math object covers three.js
// too. Lower ** to Math.pow for tracing only, then check against native **.
function harness(factory,game,end,math){
  const encode=s=>JSON.stringify(s,(_,v)=>v===undefined?'@undefined':Object.is(v,-0)?'@-0':v)
  let spy
  if(math)for(const name of Object.getOwnPropertyNames(Math)){
    const fn=Math[name]
    if(typeof fn==='function')math[name]=(...args)=>{
      const value=fn(...args)
      return spy?spy(name,args,value):value
    }
  }
  const core=math?factory(math):factory
  const initial=()=>core.create(false,game.setup.seed,game.setup)
  const advance=s=>core.step(s,game.actions[Math.floor(s.tick/core.BRAIN)])
  const frames=[]
  const state=initial()
  for(;;){
    frames.push(encode(state))
    if(state.tick===end||state.winner!==null)break
    advance(state)
  }
  return {
    frames,
    async prefix(i,rows=frames){
      const bytes=new TextEncoder().encode(rows.slice(0,i+1).join('\n'))
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join(',')
    },
    trace(tick,replace={},watch=-1){
      let s
      if(tick){
        s=initial()
        while(s.tick<tick-1)advance(s)
      }
      const calls=[]
      let stack
      spy=(name,args,value)=>{
        const id=calls.length
        if(id===watch)stack=new Error().stack
        const actual=Object.hasOwn(replace,id)?replace[id]:value
        calls.push([name,args,actual])
        return actual
      }
      if(tick)advance(s)
      else s=initial()
      spy=undefined
      return {snapshot:encode(s),calls,stack}
    },
    async compare(samples,expected){
      // A diagnostic oracle for these operands only, not a portable math
      // library. Replay from scratch without supplying any Node state.
      const tables={},sameInputs={}
      for(const [name,rows] of Object.entries(samples)){
        const different=rows.filter(([a,v])=>!Object.is(name==='pow'?a[0]**a[1]:Math[name](...a),v))
        if(different.length)tables[name]=new Map(different.map(([a,v])=>[encode(a),v]))
        sameInputs[name]={distinct:rows.length,different:different.length}
      }
      const repaired={}
      const all=Object.keys(tables)
      const omitOne=all.length>2?all.map(skip=>all.filter(k=>k!==skip)):[]
      for(const names of [...all.map(k=>[k]),...omitOne,all]){
        const rows=[]
        spy=(name,args,v)=>names.includes(name)?tables[name].get(encode(args))??v:v
        const s=initial()
        while(true){
          rows.push(encode(s))
          if(s.tick===end||s.winner!==null)break
          advance(s)
        }
        spy=undefined
        repaired[names.join('+')]=await this.prefix(end,rows)===expected
      }
      return {sameInputs,repaired}
    },
    sample(){
      const s=initial(),samples={}
      spy=(name,args,value)=>{
        const rows=samples[name]??=new Map()
        if(rows.size<(['sin','cos','pow','atan2','hypot'].includes(name)?Math.max(24000,40*end):2048)&&Number.isFinite(value)&&args.every(Number.isFinite))
          rows.set(encode(args),[args,name==='pow'?args[0]**args[1]:value])
        return value
      }
      while(s.tick<end)advance(s)
      spy=undefined
      return Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,[...v.values()]]))
    }
  }
}
async function bundle(lower){
  const {outputFiles}=await build({entryPoints:['src/core.ts'],write:false,bundle:true,format:'iife',
    platform:'browser',target:'es2022',globalName:'sim',outfile:'trace.js',sourcemap:'external',
    supported:lower?{'exponent-operator':false}:{}})
  const code=outputFiles.find(f=>f.path.endsWith('.js')).text
  const map=new SourceMap(JSON.parse(outputFiles.find(f=>f.path.endsWith('.map')).text))
  return {code,map}
}
function changes(a,b,path='',out=[]){
  if(Object.is(a,b))return out
  if(a&&b&&typeof a==='object'&&typeof b==='object'){
    for(const k of new Set([...Object.keys(a),...Object.keys(b)]))changes(a[k],b[k],path+'.'+k,out)
  }else out.push({path,node:a,browser:b})
  return out
}

const native=harness({step,create,BRAIN},game,end)
const {code,map}=await bundle(true)
const math=Object.create(Math)
// Only the local build output is executable. The recording stays data.
const core=Function('Math',code+'\nreturn sim\n//# sourceURL=trace.js')
const node=harness(core,game,end,math)
if(await node.prefix(end)!==await native.prefix(end))throw Error('Node 探针改变了结果')
const dir=await mkdtemp('.cache/trace-')
let browser
try{
  const path=join(dir,'trace.html')
  await writeFile(path,'<!doctype html><meta charset=utf-8>')
  browser=await playwright[type].launch({headless:true,executablePath:process.env.ARENA_BROWSER,
    ...type==='chromium'?{args:['--mute-audio']}:{firefoxUserPrefs:{'media.volume_scale':'0.0','media.autoplay.default':5}}})
  const page=await browser.newPage()
  await page.goto(pathToFileURL(path).href+'?silent=1')
  await page.addScriptTag({content:(await bundle(false)).code+';globalThis.nativeCore=sim'})
  await page.addScriptTag({content:'globalThis.probe='+harness.toString()+';globalThis.m=Object.create(Math);globalThis.traced=(function(Math){'+code+';return sim})'})
  await page.evaluate(async({game,end})=>{
    window.test=probe(traced,game,end,m)
    if(await test.prefix(end)!==await probe(nativeCore,game,end).prefix(end))throw Error('浏览器探针改变了结果')
  },{game,end})
  const result={node:process.version,browser:type+' '+browser.version(),file,end}
  // Hash the complete prefix. A transient difference may disappear later.
  let lo=-1,hi=end+1
  while(hi-lo>1){
    const mid=(lo+hi)>>1
    if(await node.prefix(mid)===await page.evaluate(i=>test.prefix(i),mid))lo=mid
    else hi=mid
  }
  result.firstTick=hi>end?null:hi
  if(hi<=end){
    const a=node.trace(hi),b=await page.evaluate(i=>test.trace(i),hi)
    if(a.snapshot!==node.frames[hi]||!await page.evaluate(({i,s})=>test.frames[i]===s,{i:hi,s:b.snapshot}))
      throw Error('调用追踪未重现原帧')
    result.fields=changes(JSON.parse(a.snapshot),JSON.parse(b.snapshot))
    const key=o=>JSON.stringify(o,(_,v)=>Object.is(v,-0)?'@-0':v)
    const fix={},causes=[]
    let row=b
    // Correct one call at a time, always with identical operands. Then
    // remove each correction to identify ones that actually affected state.
    for(let pass=0;pass<128&&row.snapshot!==a.snapshot;pass++){
      const id=a.calls.findIndex((v,i)=>key(v)!==key(row.calls[i]))
      if(id<0||key(a.calls[id].slice(0,2))!==key(row.calls[id]?.slice(0,2)))break
      const stack=node.trace(hi,{},id).stack
      const sites=[...stack.matchAll(/trace\.js:(\d+):(\d+)/g)].map(([,l,c])=>{
        const entry=map.findEntry(+l-3,+c-1)
        return entry.originalSource+':'+(entry.originalLine+1)+':'+(entry.originalColumn+1)
      })
      causes.push({index:id,sites,node:a.calls[id],browser:row.calls[id]})
      fix[id]=a.calls[id][2]
      row=await page.evaluate(({i,fix})=>test.trace(i,fix),{i:hi,fix})
    }
    result.restored=row.snapshot===a.snapshot
    result.firstCall=causes[0]
    result.corrections=causes.length
    result.necessary=[]
    if(result.restored)for(const c of causes){
      const omit={...fix}
      delete omit[c.index]
      const checks=await page.evaluate(({i,id,value,omit,s})=>({
        needed:test.trace(i,omit).snapshot!==s,alone:test.trace(i,{[id]:value}).snapshot===s
      }),{i:hi,id:c.index,value:fix[c.index],omit,s:a.snapshot})
      if(checks.needed)result.necessary.push({...c,...checks})
    }
  }
  Object.assign(result,await page.evaluate(({json,expected})=>
    test.compare(JSON.parse(json,(_,v)=>v==='@-0'?-0:v),expected),{
    json:JSON.stringify(node.sample(),(_,v)=>Object.is(v,-0)?'@-0':v),expected:await node.prefix(end)}))
  console.log(JSON.stringify(result,null,2))
}finally{
  await browser?.close()
  await rm(dir,{recursive:true,force:true})
}
