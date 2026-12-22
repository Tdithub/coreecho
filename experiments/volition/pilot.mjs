import {isDeepStrictEqual as equal} from 'node:util';
import {coordinate,position,compare} from '../person-view/strict.mjs';

const ownKinds=new Set(['experience','feeling','purpose','doubt','reflection']);
const fields=['subjectKey','topic','operationId','recordedDay','millis','ordinal','speakerKey','kind','text','rootId'];
const text=s=>typeof s==='string' && s.trim().length>0;
const id=s=>text(s) && s.trim()===s && !s.startsWith('legacy:');
const exact=(obj,keys)=>obj!=null && typeof obj==='object' && !Array.isArray(obj) &&
  Reflect.ownKeys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
const packets=new WeakSet();

// An internal, synthetic snapshot only. Equal timestamps carry no precedence:
// retain stable input order for presentation, never choose a winner.
export function prepare({scope,asOf,records}){
  if(!scope||!id(scope.subjectKey)||scope.subjectKey==='self'||!id(scope.topic))throw Error('BAD_SCOPE');
  if(!Array.isArray(asOf)||asOf.length!==3)throw Error('BAD_CLOCK');
  const cutoff=coordinate(...asOf);
  const {subjectKey,topic}=scope;
  if(!Array.isArray(records))throw Error('BAD_RECORD');
  const seen=new Map();
  for(const r of records){
    if(!r||typeof r!=='object')throw Error('BAD_RECORD');
    if(r.subjectKey!==subjectKey||r.topic!==topic)continue;
    if(compare(position(r),cutoff)>0)continue;
    const speaker=r.kind==='statement'?subjectKey:'self';
    if(!exact(r,fields)||!id(r.operationId)||!id(r.rootId)||!text(r.text)||r.speakerKey!==speaker||
       (r.kind!=='statement'&&!ownKinds.has(r.kind)))throw Error('BAD_RECORD');
    const copy=Object.fromEntries(fields.map(k=>[k,r[k]]));
    if(seen.has(r.operationId)&&!equal(seen.get(r.operationId),copy))throw Error('OP_CONFLICT');
    seen.set(r.operationId,Object.freeze(copy));
  }
  const ordered=[...seen.values()].sort((a,b)=>compare(position(a),position(b)));
  const packet=Object.freeze({scope:Object.freeze({subjectKey,topic}),asOf:Object.freeze(cutoff),records:Object.freeze(ordered)});
  packets.add(packet);
  return packet;
}

// A valid reference says nothing about whether the cited text supports the
// respondent's words. No status here authorizes contact or evaluates character.
export function inspectChoice(packet,response){
  const invalid={status:'INVALID'};
  if(!packets.has(packet))return invalid;
  if(response===undefined)return {status:'COLLECTION_ERROR'};
  if(response===null)return {status:'UNOBSERVED'};
  if(!exact(response,['inclination','basis','counter','unknown'])||
     !text(response.inclination)||!text(response.unknown))return invalid;
  const roots=new Map(packet.records.map(r=>[r.operationId,r.rootId]));
  const used=new Set();
  for(const group of [response.basis,response.counter]){
    if(!Array.isArray(group)||group.length===0||group.length>roots.size)return invalid;
    for(const ref of group){
      const root=roots.get(ref);
      if(!root||used.has(root))return invalid;
      used.add(root);
    }
  }
  return {status:'REVIEW_REQUIRED'};
}

export function recordObservation(packet,response){
  if(response===undefined)return {status:'COLLECTION_ERROR'};
  const copy=structuredClone(response);
  return {...inspectChoice(packet,copy),response:copy};
}
