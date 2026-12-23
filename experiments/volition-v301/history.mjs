import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {coordinate,compare} from '../person-view/strict.mjs';
import {follow} from '../volition-v204/follow.mjs';
import {question} from '../volition-v205/deck.mjs';

const raw=readFileSync(new URL('scenario.json',import.meta.url));
if(createHash('sha256').update(raw).digest('hex')!=='312a9049b8cc305ad5b72155e4ae55000efb385f2226715742540f9548864aaa') throw Error('SOURCE_CHANGED');
const {scope,anchor,materials,entries,alternative,times}=JSON.parse(raw);
const frame=follow([])(...anchor);
const opening=question(frame);
if(!same(scope,{...frame.history.scope,questionId:frame.history.unresolved.id})) throw Error('BAD_ANCHOR');

const byTime=(a,b)=>compare(a.recorded,b.recorded);
const inScope=row=>Object.keys(scope).every(key=>row[key]===scope[key]);
const dimensions=new Set(['curiosity','asking','urgency','importance','listening']);
function freeze(value) {
  if(value && typeof value==='object') {
    for(const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

// Branches select supplied records, not an outcome inferred from the invitation.
export function sources(branch='hear') {
  if(!['hear','notNow','none'].includes(branch)) throw Error('BAD_BRANCH');
  const rows=materials.map(([id,occurred,recorded,speaker,kind,text])=>({
    ...scope,id,occurred,recorded,speaker,kind,text:kind==='question'?opening:text
  }));
  const choices=entries.slice(0,-1);
  if(branch!=='none') choices.push(branch==='hear'?entries.at(-1):alternative);
  for(const [id,occurred,recorded,kind,text,reason,basis] of choices) {
    rows.push({...scope,id,occurred,recorded,speaker:'self',kind,text,reason,basis});
  }
  return structuredClone(rows.sort(byTime));
}

function clock(t) {
  if(!Array.isArray(t) || t.length!==3) throw Error('BAD_CLOCK');
  return coordinate(...t);
}

function validateBasis(row,seen) {
  if(row.speaker!=='self' || !Array.isArray(row.basis) || !row.basis.length ||
     new Set(row.basis).size!==row.basis.length) throw Error('BAD_BASIS');
  for(const ref of row.basis) {
    const source=seen.get(ref);
    if(!source || source.occurred>row.occurred || byTime(source,row)>=0) throw Error('BAD_BASIS');
  }
}

// Only a historical prefix is returned. No carried-forward decision or action queue.
export function replay(branch='hear',rows=sources(branch)) {
  const catalog=sources(branch);
  const input=structuredClone(rows.filter(inScope));
  return (...time)=>{
    const asOf=clock(time);
    const prefix=input.filter(r=>compare(clock(r.recorded),asOf)<=0).sort(byTime);
    const seen=new Map();
    const result={scope:{...scope},asOf,materials:[],entries:[]};
    let previous;
    for(const row of prefix) {
      if(seen.has(row.id)) {
        if(!same(seen.get(row.id),row)) throw Error('ID_CONFLICT');
        continue;
      }
      if(previous && byTime(previous,row)===0) throw Error('AMBIGUOUS_ORDER');
      if(!Number.isInteger(row.occurred) || row.occurred<1 || row.occurred>row.recorded[0]) throw Error('BAD_TIME');
      if(dimensions.has(row.kind)) {
        validateBasis(row,seen);
        result.entries.push(row);
      } else result.materials.push(row);
      seen.set(row.id,row);
      previous=row;
    }
    // Missing data in a selected branch is an error, not evidence of silence.
    if(!same([...seen.values()],catalog.filter(r=>compare(r.recorded,asOf)<=0))) throw Error('UNEXPECTED_HISTORY');
    return freeze(result);
  };
}

export function snapshots() {
  return Object.fromEntries(['hear','notNow','none'].map(branch=>{
    const at=replay(branch);
    return [branch,times.map(t=>at(...t))];
  }));
}
if(import.meta.main) console.log(JSON.stringify(snapshots(),null,2));
