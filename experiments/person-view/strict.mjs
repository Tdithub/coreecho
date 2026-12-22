// Third-round lab. Day + millisecond + persisted ordinal are separate from input order.
import {isDeepStrictEqual} from 'node:util';
import {engine} from './offline-m2/unified.mjs';

export function coordinate(day,ms,ordinal){
  if(!Number.isInteger(day)||day<1||day>31||!Number.isInteger(ms)||ms<0||ms>=86400000||
    !Number.isSafeInteger(ordinal)||ordinal<0)throw Error('BAD_CLOCK');
  return [day,ms,ordinal];
}
export function position(r){return coordinate(r.recordedDay,r.millis,r.ordinal)}
export const compare=(a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2];

// An independent public source registry, not a classifier. Never derive this
// registry from a row's visibility flag. No approval => no public output.
export function strictView(input,scope,registry=[]){
  const scoped=r=>r.subjectKey===scope.subjectKey&&r.topic===scope.topic;
  const rows=structuredClone(input.filter(scoped));
  const publicRecords=structuredClone(registry.filter(scoped));
  const directory={subjects:[scope.subjectKey],topics:[scope.topic]};
  const build=batch=>engine(batch,directory).select(scope);
  function permitted(row){
    const proofs=publicRecords.filter(r=>r.operationId===row.operationId);
    return proofs.length===1&&row.visibility==='public'&&isDeepStrictEqual(proofs[0],row);
  }
  function asOf(day,ms=86399999,ordinal=Number.MAX_SAFE_INTEGER){
    const cutoff=coordinate(day,ms,ordinal);
    const known=rows.filter(r=>compare(position(r),cutoff)<=0).sort((a,b)=>compare(position(a),position(b)));
    const seen=new Map(),batch=[];
    for(const r of known){
      if(seen.has(r.operationId)){
        if(!isDeepStrictEqual(seen.get(r.operationId),r))throw Error('OP_CONFLICT');
        continue;
      }
      if(batch.length&&compare(position(batch.at(-1)),position(r))===0)throw Error('AMBIGUOUS_ORDER');
      seen.set(r.operationId,r);batch.push(r);
    }
    const internal=build(batch);
    const approved=batch.filter(permitted).map(({millis,ordinal,...rest})=>rest);
    return {decision:internal.at(day).decision,group:build(approved).group(day),
      revisions:internal.revisions(day).map(entry=>{
        const r=seen.get(entry.operations[0][0]);
        return {...entry,millis:r.millis,ordinal:r.ordinal};
      })};
  }
  return {asOf};
}
