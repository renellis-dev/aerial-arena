// Wrap the original examples, keeping the same default kit as the built-ins.
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {formatPilotFile} from '../src/pilotFile.ts'
import {sortieEngine} from '../src/sortieReplay.ts'
import {matchSetup} from '../src/catalog.ts'

const out=process.argv[2]??'.cache/league-pilots'
await mkdir(out,{recursive:true})
for(const id of ['pilot','rival']){
  const code=await readFile('examples/'+id+'.js','utf8')
  const source=formatPilotFile({...matchSetup().blue,callsign:id,author:'examples',engine:sortieEngine.version},code)
  await writeFile(join(out,id+'.pilot.js'),source,{flag:'wx'})
}
