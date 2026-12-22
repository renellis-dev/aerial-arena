import {parentPort,workerData} from 'node:worker_threads'
import {serveTask,taskPool,capacity} from '../invite/parallel.mjs'
import {checkPilot,train,practiceGame} from '../invite/practice.mjs'
import {selftest} from './driving.mjs'
if(workerData.kind==='check-pilot'){
  serveTask(checkPilot)
}else if(workerData.kind==='practice-game'){
  serveTask(practiceGame)
}else{
  // Only the private judge loads coaches. Each child receives just its pair.
  const limit=capacity()
  const pool=limit>1?taskPool(import.meta.filename,'practice-game',limit):null
  globalThis.__aaOpponents=workerData.coaches
  const beat=()=>parentPort.postMessage({beat:true})
  parentPort.on('message',async item=>{
    try{
      const data=item.op==='practice'?await train(item.payload,beat,pool):
        item.op==='selftest'?await selftest(item.payload,beat):await checkPilot(item.payload.file)
      parentPort.postMessage({data})
    }catch{
      // No exception text from another seat is returned.
      parentPort.postMessage({error:'裁判未完成本次核验，请再次运行，未计入练习。'})
    }
  })
}
