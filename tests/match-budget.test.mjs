import test from 'node:test'
import assert from 'node:assert/strict'
import {compile,PilotTimeout} from '../src/brain.ts'
import {create,sense} from '../src/core.ts'

const view=sense(create(),0)
const check=(phase,limit)=>e=>{
  assert.ok(e instanceof PilotTimeout)
  assert.deepEqual(e.event,{type:'match_cpu_limit',phase,unit:'interrupts',interrupts:limit,limit})
  return true
}

test('整局额度含加载，单次均未超限也会在同一回调耗尽，重试不能重置总量',async()=>{
  for(let i=0;i<2;i++){
    const vm=await compile('function pilot(){let x=0;for(let i=0;i<23500;i++)x+=i;return {up:x%2}}',
      {interruptLimit:10,matchInterruptLimit:8})
    try{
      const load=vm.totalInterrupts
      assert.ok(load>0)
      assert.deepEqual(vm.tick(view),{up:0})
      assert.equal(vm.totalInterrupts,load+vm.interrupts)
      assert.throws(()=>vm.tick(view),check('tick',8))
      assert.ok(vm.interrupts<10)
      assert.throws(()=>vm.tick(view),check('tick',8))
      assert.equal(vm.totalInterrupts,8)
    }finally{vm.dispose()}
  }
})

test('加载也受整局预算约束，两项同时耗尽归为整局，拒绝无效配置',async()=>{
  for(const matchInterruptLimit of [1,12])
    await assert.rejects(compile('while(true){}',{interruptLimit:2,matchInterruptLimit}),check('load',matchInterruptLimit))
  for(const matchInterruptLimit of [0,-1,.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])
    await assert.rejects(compile('',{interruptLimit:3,matchInterruptLimit}),/整局预算/)
  await assert.rejects(compile('',{matchInterruptLimit:10}),/单次/)
})
