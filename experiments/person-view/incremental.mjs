// One scoped, append-only experiment. Cache revisions, never accept cached
// decisions as import data. A late fact invalidates every later revision.
import {isDeepStrictEqual} from 'node:util';
import {coordinate,position,compare} from './strict.mjs';
import {createView} from './offline-m2/cognition.mjs';
import {normalize,standalone} from './offline-m2/replay.mjs';
import {describe,validScope} from './offline-m2/unified.mjs';

function upperBound(rows,clock){
  let lo=0,hi=rows.length;
  while(lo<hi){
    const mid=lo+Math.floor((hi-lo)/2);
    if(compare(position(rows[mid]),clock)<=0)lo=mid+1;
    else hi=mid;
  }
  return lo;
}

export function incremental({subjectKey,topic},registry=[]){
  if(!validScope(subjectKey,topic))throw Error('UNKNOWN_SCOPE');
  const scope={subjectKey,topic};
  const scoped=r=>r.subjectKey===subjectKey&&r.topic===topic;
  const raw=new Map(),ordered=[],facts=[],log=[],proofs=new Map();
  for(const row of structuredClone(registry.filter(scoped))){
    proofs.set(row.operationId,proofs.has(row.operationId)?null:row);
  }
  let stats={reused:0,rebuilt:0};
  let previous=null,last=null;
  function append(input){
    const row=structuredClone(input);
    if(!scoped(row))throw Error('WRONG_SCOPE');
    if(raw.has(row.operationId)){
      if(!isDeepStrictEqual(raw.get(row.operationId),row))throw Error('OP_CONFLICT');
      return false;
    }
    const clock=position(row),i=upperBound(ordered,clock);
    if(i&&compare(position(ordered[i-1]),clock)===0)throw Error('AMBIGUOUS_ORDER');
    const [normalized]=normalize([row]);
    if(row.action==='recall' && (typeof row.target!=='string'||!row.target||row.target.trim()!==row.target))throw Error('BAD_RECALL');
    if(row.action!=='recall'){
      const j=upperBound(facts,clock);
      facts.splice(j,0,normalized);
      if(j<log.length){log.length=j;previous=null;}
    }
    raw.set(row.operationId,row);
    ordered.splice(i,0,row);
    if(last&&i<last.length)last=null;
    return true;
  }
  function asOf(day,ms=86399999,ordinal=Number.MAX_SAFE_INTEGER){
    const cutoff=coordinate(day,ms,ordinal);
    const length=upperBound(ordered,cutoff),n=upperBound(facts,cutoff);
    const reused=Math.min(n,log.length);
    if(last?.length===length){
      stats={reused,rebuilt:0};
      return structuredClone(last.output);
    }
    if(n>log.length){
      let before=previous??createView(facts.slice(0,log.length),scope).at(day);
      while(log.length<n){
        const row=facts[log.length];
        const after=createView(facts.slice(0,log.length+1),scope).at(row.recordedDay);
        log.push({...describe(before,after,[row],scope),millis:row.millis,ordinal:row.ordinal});
        previous=before=after;
      }
    }
    const output={...projectCurrent(day,length,n),revisions:log.slice(0,n)};
    stats={reused,rebuilt:n-reused};
    last={length,output};
    return structuredClone(output);
  }
  // A current-only query must not materialize every previous revision.
  // It still recomputes the facts in this scope, including recall attempts.
  function projectCurrent(day,length,n){
    const current=createView(facts.slice(0,n),scope);
    const publicRows=[];
    let known=0;
    for(let i=0;i<length;i++){
      const row=ordered[i];
      if(row.action==='recall'){
        current.recall(row.target,row.recordedDay,known);
        continue;
      }
      known++;
      if(row.visibility==='public'&&isDeepStrictEqual(proofs.get(row.operationId),row)){
        const {millis,ordinal,...record}=row;
        if(standalone(record))publicRows.push(record);
      }
    }
    const group=createView(normalize(publicRows),scope).at(day).facts.map(f=>({text:f.sources[0].text}));
    return {decision:current.at(day),group};
  }
  function current(day,ms=86399999,ordinal=Number.MAX_SAFE_INTEGER){
    const cutoff=coordinate(day,ms,ordinal);
    return projectCurrent(day,upperBound(ordered,cutoff),upperBound(facts,cutoff));
  }
  return {append,asOf,current,exportRows:()=>structuredClone([...raw.values()]),stats:()=>({...stats})};
}
