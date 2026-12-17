import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {parsePilotFile,formatPilotFile} from '../src/pilotFile.ts'
import {compile} from '../src/brain.ts'
import {create,sense} from '../src/core.ts'

const meta={callsign:'白鹞',author:'A: B',jet:'raven',gun:'classic',pack:'MMSSFF--',engine:'0.31.1'}
const code='function pilot(view){return {thrust:view.time}}\n'
const source=formatPilotFile(meta,code)

test('注释头可直接运行，整备正规化，原始 UTF-8 全文参与身份计算',async()=>{
  assert.equal(formatPilotFile({...meta,pack:'sFmFms'},code),source)
  assert.equal(formatPilotFile({...meta,pack:'-'},code).includes('pack: --------'),true)
  const files=[source,'\uFEFF'+source,source.replaceAll('\n','\r\n'),source+' ',source.replace('白鹞','白鹭')]
  const ids=new Set()
  for(const file of files){
    const p=await parsePilotFile(file)
    assert.equal(p.source,file)
    assert.equal(p.sha256,createHash('sha256').update(file).digest('hex'))
    ids.add(p.sha256)
    const brain=await compile(file)
    try{assert.deepEqual(brain.tick(sense(create(),0)),{thrust:0})}finally{brain.dispose()}
  }
  assert.equal(ids.size,files.length)
  const parsed=await parsePilotFile(source)
  assert.deepEqual(parsed,{...meta,source,code,sha256:parsed.sha256})
  assert.equal(formatPilotFile(parsed,parsed.code),source)
})

test('拒绝隐藏选项、无效整备、缺字段、重复字段与注释注入',async()=>{
  for(const [key,value] of Object.entries({jet:'prototype',gun:'pod',pack:'PF',engine:'x',author:'',callsign:'  '})){
    assert.throws(()=>formatPilotFile({...meta,[key]:value},code))
    await assert.rejects(parsePilotFile(source.replace(meta[key],value)))
  }
  for(const value of ['a*/','a\ngun: laser','a\u2028b','\x00'])
    assert.throws(()=>formatPilotFile({...meta,author:value},code))
  for(const file of [code,source+code.repeat(1000),source.replace('*/',''),source.replace(code,''),
    source.replace('jet:', 'jet: volt\njet:'),source.replace('jet:','type:'),source.replace(code,source),
    source.replace('author: A: B',''),source.replace('classic','burst')])
    await assert.rejects(parsePilotFile(file))
})
