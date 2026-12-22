// New file cups pin the exact candidate generator in addition to the
// original rules. Never resolve executable code inside an event directory.
// The caller independently verifies the result with the unchanged JS judge.
import {build} from 'esbuild'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {acceleration} from './plugin.mjs'
import {portable,hash,root} from './artifact.mjs'
import {frozenBuild} from '../frozen-351.mjs'

export async function candidate(){
  await frozenBuild()
  const result=await build({absWorkingDir:root,platform:'node',target:'node24',format:'cjs',
    bundle:true,minify:true,write:false,plugins:[acceleration(portable())],
    stdin:{resolveDir:root,contents:`export {runContest} from './src/contest.ts'
      export {backend} from './tools/engine/runtime.mjs'`}})
  const bytes=result.outputFiles[0].contents
  return {bytes,id:'rust-wasm-1/'+hash(bytes)}
}
// Type-stripping the same TypeScript graph separately on every Node worker
// is expensive in short stages. Bundle it once without acceleration plugins.
// Verification does not require the original candidate to be installed.
async function referee(){
  const result=await build({absWorkingDir:root,platform:'node',target:'node24',format:'cjs',
    entryPoints:['tools/duet/cup-worker.mjs'],bundle:true,minify:true,write:false})
  return result.outputFiles[0].contents
}
export async function openRunner(id,verify=false){
  if(id===undefined)return null
  if(verify)await frozenBuild()
  const [current,judge]=await Promise.all([verify?null:candidate(),referee()])
  if(current&&id!==current.id)throw Error('本场推演内核不同，请使用创建本场时的代码和依赖')
  const dir=mkdtempSync(join(tmpdir(),'arena-cup-'))
  const file=current?join(dir,'flight.cjs'):undefined,worker=join(dir,'referee.cjs')
  const close=()=>rmSync(dir,{recursive:true,force:true,maxRetries:3})
  try{
    if(current)writeFileSync(file,current.bytes,{flag:'wx',mode:0o600})
    writeFileSync(worker,judge,{flag:'wx',mode:0o600})
    return {file,worker,close}
  }catch(e){close();throw e}
}
