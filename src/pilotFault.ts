// Public replays carry a category only. Script exception strings and stacks
// stay on the local side of the interpreter boundary.
type Phase='load'|'tick'
export type TimeoutEvent={type:'timeout'|'match_cpu_limit',phase:Phase,
  interrupts:number,unit:'ms'|'interrupts',limit:number}
export type ProgramEvent={type:'invalid'|'crash'|'output_limit'|'oom',phase:Phase}
export class PilotFault extends Error{
  event:ProgramEvent
  constructor(message:string,type:ProgramEvent['type']='invalid',phase:Phase='tick'){
    super(message)
    this.event={type,phase}
  }
}
export class PilotTimeout extends Error{
  event:TimeoutEvent
  constructor(event:TimeoutEvent){super('interrupted');this.event=event}
}

export function validateBudget(interruptLimit:number,matchInterruptLimit?:number){
  if(!Number.isInteger(interruptLimit)||interruptLimit<1||!Number.isSafeInteger(interruptLimit*6))
    throw Error('中断预算须为正整数且加载预算不能溢出')
  if(matchInterruptLimit!==undefined&&(!Number.isSafeInteger(matchInterruptLimit)||matchInterruptLimit<1))
    throw Error('整局预算须为正整数')
}
