// Counterfactual simulation on frozen actions. Never writes or relabels a replay.
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import {readFile,readdir,mkdtemp,writeFile,rm} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import * as core from '../src/core.ts'
import {replaySortie} from '../src/sortieReplay.ts'

const [type,dir]=process.argv.slice(2)
const playwright=createRequire(resolve('.cache/browser/run.cjs'))('playwright-core')
if(!['chromium','firefox'].includes(type)||!dir)throw Error('需要 chromium 或 firefox 和 Node 录像目录')
async function run(core,s,digits){
  const scale=10**digits
  function round(o){
    for(const k in o){
      const v=o[k]
      if(v&&typeof v==='object')round(v)
      else if(typeof v==='number'&&!Number.isInteger(v))o[k]=Math.round(v*scale)/scale
    }
  }
  const state=core.create(false,s.setup.seed,s.setup),checks=[]
  round(state)
  while(state.winner===null&&state.tick<s.result.tick){
    core.step(state,s.actions[Math.floor(state.tick/core.BRAIN)])
    round(state)
    if(state.tick%600===0||state.winner!==null||state.tick===s.result.tick){
      const text=JSON.stringify(state,(_,v)=>v===undefined?'@undefined':Object.is(v,-0)?'@-0':v)
      const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
      checks.push(Array.from(new Uint8Array(hash)).join(','))
    }
  }
  return {checks,outcome:[state.tick,state.winner,state.reason,...state.p.map(p=>p.life)]}
}
const bundle=await build({entryPoints:['src/core.ts'],write:false,bundle:true,globalName:'sim',target:'es2022'})
const temp=await mkdtemp('.cache/quant-')
let browser
try{
  const path=join(temp,'index.html')
  await writeFile(path,'<!doctype html><meta charset=utf-8>')
  browser=await playwright[type].launch({headless:true,executablePath:process.env.ARENA_BROWSER,
    ...type==='chromium'?{args:['--mute-audio']}:{firefoxUserPrefs:{'media.volume_scale':'0.0','media.autoplay.default':5}}})
  const page=await browser.newPage()
  await page.goto(pathToFileURL(path).href+'?silent=1')
  await page.addScriptTag({content:bundle.outputFiles[0].text+';globalThis.run='+run.toString()})
  const records=[]
  for(const file of (await readdir(dir)).filter(f=>f.endsWith('.sortie.json')).sort()){
    const s=JSON.parse(await readFile(join(dir,file)))
    const state=await replaySortie(s),original=[state.tick,state.winner,state.reason,...state.p.map(p=>p.life)]
    for(const digits of [6,9]){
      const [node,other]=await Promise.all([run(core,s,digits),page.evaluate(({s,digits})=>run(sim,s,digits),{s,digits})])
      const first=node.checks.findIndex((hash,i)=>hash!==other.checks[i])
      records.push({file,digits,firstMismatch:first<0?null:Math.min((first+1)*600,node.outcome[0],other.outcome[0]),
        original,node:node.outcome,browser:other.outcome})
    }
  }
  console.log(JSON.stringify({runtime:type+' '+browser.version(),records},null,2))
}finally{
  await browser?.close()
  await rm(temp,{recursive:true,force:true})
}
