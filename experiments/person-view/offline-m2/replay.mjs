import {isDeepStrictEqual} from 'node:util';
import {createView} from './cognition.mjs';

const day=n=>Number.isInteger(n)&&n>=1&&n<=31;
const valid=x=>typeof x==='string'&&x.length>0&&x.trim()===x;
// Offline batches only. Keep the unknown flag: the projection is not a guessed event date.
export function normalize(rows){
  const unique=new Map();
  for(const row of rows){
    if(!valid(row.operationId))throw Error('BAD_ID');
    const previous=unique.get(row.operationId);
    if(previous){
      if(!isDeepStrictEqual(previous,row))throw Error('OP_CONFLICT');
      continue;
    }
    unique.set(row.operationId,structuredClone(row));
  }
  return [...unique.values()].map(r=>{
    if(r.occurredDay===null){
      if(r.unknownOccurredAt!==true||!day(r.importDay)||r.importDay>r.recordedDay)throw Error('BAD_IMPORT_TIME');
      r.occurredDay=r.importDay;
    }
    if(!day(r.occurredDay)||!day(r.recordedDay)||r.occurredDay>r.recordedDay)throw Error('BAD_TIME');
    return r;
  }).sort((a,b)=>a.recordedDay-b.recordedDay);
}

// No private-derived decision is passed into this function. Recompute from
// independent public input only; deny extra provenance fields by default.
const publicKeys=new Set(['operationId','occurredDay','recordedDay','eventId','rootId','claimId',
  'direction','text','subjectKey','speakerKey','topic','visibility','assertionKind','claimStatus','sourceType']);
export function standalone(r){
  return r.visibility==='public' && r.assertionKind==='verified' && r.claimStatus==='supported' &&
    (r.sourceType==='original'||r.sourceType==='verification') &&
    Object.keys(r).every(k=>publicKeys.has(k)) &&
    [r.operationId,r.eventId,r.claimId,r.rootId,r.speakerKey,r.text].every(valid);
}

export function timeline(rows,{subjectKey,topic}){
  const scope={subjectKey,topic};
  const input=structuredClone(rows.filter(r=>r.subjectKey===subjectKey&&r.topic===topic));
  const internal=createView(normalize(input),scope);
  const publicOnly=createView(normalize(input.filter(standalone)),scope);
  return {
    at:d=>internal.at(d),
    group(d){
      const {facts}=publicOnly.at(d);
      return facts.map(f=>({text:f.sources[0].text}));
    },
  };
}
