import test from 'node:test'
import assert from 'node:assert/strict'
import {compile,PilotTimeout} from '../src/brain.ts'
import {create,sense} from '../src/core.ts'

const view=sense(create(),0)
test('中断预算在每次调用时重置，按同一历史逐项复现',async()=>{
  async function run(){
    const trace=[]
    const p=await compile('function pilot(){let x=0;for(let i=0;i<23500;i++)x+=i;return {up:x%2}}',
      {interruptLimit:10})
    try{for(let i=0;i<20;i++){assert.deepEqual(p.tick(view),{up:0});trace.push(p.interrupts)}}
    finally{p.dispose()}
    assert.equal(trace.length,20)
    assert.ok(trace.every(n=>n>0&&n<10))
    return trace
  }
  assert.deepEqual(await run(),await run())
})

test('第 N 次中断终止决策，加载单独计量，程序报错不可冒充超时',async()=>{
  const check=(phase,limit)=>e=>{
    assert.ok(e instanceof PilotTimeout)
    assert.deepEqual(e.event,{type:'timeout',phase,limit,unit:'interrupts',interrupts:limit})
    return true
  }
  await assert.rejects(compile('while(true){}',{interruptLimit:2}),check('load',12))
  for(const interruptLimit of [1,2,10]){
    const p=await compile('function pilot(){while(true){}}',{interruptLimit})
    try{assert.throws(()=>p.tick(view),check('tick',interruptLimit))}finally{p.dispose()}
  }
  await assert.rejects(compile('throw Error("interrupted")',{interruptLimit:5}),
    e=>e.message==='interrupted'&&!(e instanceof PilotTimeout))
  for(const interruptLimit of [0,-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER])
    await assert.rejects(compile('',{interruptLimit}),/预算/)
})

test('不指定预算时仍用 14 ms 墙钟',async()=>{
  const p=await compile('function pilot(){while(true){}}')
  try{
    assert.throws(()=>p.tick(view),e=>e instanceof PilotTimeout&&e.event.unit==='ms'&&e.event.limit===14)
  }finally{p.dispose()}
})
