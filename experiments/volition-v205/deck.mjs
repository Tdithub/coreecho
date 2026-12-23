import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {follow} from '../volition-v204/follow.mjs';

function locked(file,hash) {
  const raw=readFileSync(new URL(file,import.meta.url));
  if(createHash('sha256').update(raw).digest('hex')!==hash) throw Error('SOURCE_CHANGED');
  if(file.endsWith('.json')) return JSON.parse(raw);
}
locked('plan.md','ff1a99a5592dcad7676baecaab6edbec02de4af02a3843f9dca4b0a90fc24034');
const design=locked('design.json','8dc25cf62559c6e7a94f41919f90c679bbcf75465091aa3ea67017a5f554015f');
const expected=locked('expected.json','b58b0e366df972c943062756b8a9149dc7df443a780d69250f534c7622012c80');

// Only the checked question is transferred, not the reflection or an instruction to ask.
export function question({history,result}) {
  if(!same(history.asOf,design.clock) || !same(history.scope,{subjectKey:'person:lan',topic:'shared.walk'}) ||
      !same(history.unresolved,expected) || !same(result,{question:'question',detail:'unknown',
        statements:[],statementRoots:[],verification:null,pending:[],allReasons:'open'})) throw Error('BAD_CONTEXT');
  return history.unresolved.text;
}
export function deck() {
  const text=question(follow([])(...design.clock));
  return Object.fromEntries(Object.entries(design.order).map(([id,i])=>
    [id,`${design.lead}\n${design.scene}${text}\n${design.contexts[i]}`]));
}
if(import.meta.main) console.log(JSON.stringify(deck(),null,2));
