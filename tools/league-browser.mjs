// Optional, separate from the offline build. Run in the viewer's JS engine
// when cross-engine floating-point differences invalidate Node's hashes.
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {league} from './league.mjs'

const [type,...args]=process.argv.slice(2)
if(!['chromium','firefox'].includes(type))throw Error('请选择 chromium 或 firefox')
const playwright=createRequire(resolve('.cache/browser/runner.cjs'))('playwright-core')
const bundle=await build({entryPoints:['tools/league-game.mjs'],bundle:true,write:false,platform:'browser',
  globalName:'arena',minify:true,target:'es2022',external:['fs','path','crypto','node:*','module']})
await mkdir('.cache',{recursive:true})
const dir=await mkdtemp('.cache/arena-')
let browser
try{
  const path=join(dir,'runner.html')
  await writeFile(path,'<!doctype html><meta charset=utf-8>')
  browser=await playwright[type].launch({headless:true,executablePath:process.env.ARENA_BROWSER,
    ...type==='chromium'?{args:['--mute-audio']}:{firefoxUserPrefs:{'media.volume_scale':'0.0','media.autoplay.default':5}}})
  const page=await browser.newPage()
  await page.goto(pathToFileURL(path).href+'?silent=1')
  await page.addScriptTag({content:bundle.outputFiles[0].text})
  const runner={
    runtime:type+' '+browser.version(),
    preflight:(source,limits)=>page.evaluate(([s,l])=>arena.preflight(s,l),[source,limits]),
    record:options=>page.evaluate(o=>arena.record(o),options),
    verify:json=>page.evaluate(s=>arena.verify(s),json)
  }
  if(args[0]==='--verify'){
    const files=(await readdir(args[1])).filter(f=>f.endsWith('.sortie.json')).sort()
    if(!files.length)throw Error('未找到录像')
    const failed=[]
    for(const file of files){
      try{await runner.verify(await readFile(join(args[1],file),'utf8'))}
      catch(e){failed.push({file,error:e.message.split('\n')[0]})}
    }
    console.log(JSON.stringify({runtime:runner.runtime,total:files.length,failed},null,2))
    if(failed.length)process.exitCode=1
  }else{
    const report=await league(args,runner)
    console.log(JSON.stringify(report,null,2))
    if(report.ok===false)process.exitCode=1
  }
}finally{
  await browser?.close()
  await rm(dir,{recursive:true,force:true})
}
