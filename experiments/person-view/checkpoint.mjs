import {isDeepStrictEqual} from 'node:util';
import {position,compare} from './strict.mjs';
import {appointmentView,createView} from './offline-m2/cognition.mjs';
import {describe,validScope} from './offline-m2/unified.mjs';
import {normalize} from './offline-m2/replay.mjs';

function immutable(value){
  if(value&&typeof value==='object'&&!Object.isFrozen(value)){
    for(const child of Object.values(value))immutable(child);
    Object.freeze(value);
  }
  return value;
}

// A revision index, not an alternate authority for truth or publication.
// Restrict event-local evaluation to records with no cross-event dependencies.
export function checkpointed({subjectKey,topic},{interval=64}={}){
  if(!validScope(subjectKey,topic))throw Error('WRONG_SCOPE');
  if(!Number.isSafeInteger(interval)||interval<1)throw Error('BAD_INTERVAL');
  const scope={subjectKey,topic};
  const rows=[],byId=new Map(),roots=new Map(),references=new Map();
  const deltas=[],points=[new Map()],latest=new Map(),rank=new Map();
  const localHistory=new Map();
  const empty=createView([],scope).at(1);
  let rebuilt=0;
  function append(input){
    const raw=structuredClone(input);
    if(raw.subjectKey!==subjectKey||raw.topic!==topic)throw Error('WRONG_SCOPE');
    if(byId.has(raw.operationId)){
      if(!isDeepStrictEqual(byId.get(raw.operationId),raw))throw Error('OP_CONFLICT');
      return false;
    }
    const clock=position(raw),[row]=normalize([raw]);
    if(row.action||row.assertionKind!=='verified'||row.claimStatus!=='supported'||row.interpretation||
       ![row.eventId,row.claimId,row.rootId,row.speakerKey,row.text].every(x=>typeof x==='string'&&x&&x.trim()===x))throw Error('UNSUPPORTED_RECORD');
    const links=[row.derivedFrom,row.link?.[0]==='correction'?row.link[1]:null].filter(Boolean);
    if((roots.has(row.rootId)&&roots.get(row.rootId)!==row.eventId)||
      [row.operationId,...links].some(id=>references.has(id)&&references.get(id)!==row.eventId))throw Error('CROSS_EVENT_DEPENDENCY');
    let lo=0,hi=rows.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(compare(position(rows[mid]),clock)<0)lo=mid+1;else hi=mid;}
    if(lo<rows.length&&compare(position(rows[lo]),clock)===0)throw Error('AMBIGUOUS_ORDER');
    byId.set(row.operationId,raw);roots.set(row.rootId,row.eventId);
    for(const id of [row.operationId,...links])references.set(id,row.eventId);
    rows.splice(lo,0,row);
    if(lo<deltas.length){
      deltas.length=lo;points.length=Math.floor(lo/interval)+1;
      latest.clear();
      for(const [id,state] of restore(lo))latest.set(id,state);
      localHistory.clear();
      for(let i=0;i<lo;i++){
        const id=rows[i].eventId;
        if(!localHistory.has(id))localHistory.set(id,[]);
        localHistory.get(id).push(rows[i]);
      }
    }
    return true;
  }
  function restore(length){
    const block=Math.floor(length/interval),state=new Map(points[block]);
    for(let i=block*interval;i<length;i++)state.set(rows[i].eventId,deltas[i].state);
    return state;
  }
  function build(length=rows.length){
    while(deltas.length<length){
      const i=deltas.length,row=rows[i],id=row.eventId;
      rank.set(row.operationId,i);
      const before=latest.get(id)??empty;
      const prior=localHistory.get(id)??[];
      const after=createView([...prior,row],scope).at(row.recordedDay);
      const {from,to,...details}=describe(before,after,[row],scope);
      const state={roots:after.roots,inactiveSourceIds:after.inactiveSourceIds,
        facts:after.facts,conflicts:after.conflicts,
        interpretationHistory:[],acceptance:after.acceptance,negative:after.negative,positive:after.positive,allegations:[]};
      for(const item of state.acceptance)immutable(item);
      immutable(state.conflicts);
      prior.push(row);localHistory.set(id,prior);
      deltas.push({state,details});latest.set(id,state);rebuilt++;
      if(deltas.length%interval===0)points.push(new Map(latest));
    }
  }
  // Full projection sorts the base rows before verification rows on a tied day.
  function order(a,b){
    const x=a.sources[0],y=b.sources[0];
    const fix=r=>Number(Object.hasOwn(r,'supersedesClaimIds')||r.link?.[0]==='correction');
    return x.recordedDay-y.recordedDay||fix(x)-fix(y)||rank.get(x.operationId)-rank.get(y.operationId);
  }
  function snapshot(state){
    const facts=[],conflicts=[],accepted=new Map();
    for(const v of state.values()){
      facts.push(...v.facts);conflicts.push(...v.conflicts);
      v.facts.forEach((f,i)=>accepted.set(f,v.acceptance[i]));
    }
    facts.sort(order);conflicts.sort(order);
    return Object.freeze({stance:appointmentView(facts,topic).stance,
      accepted:Object.freeze(facts.map(f=>accepted.get(f))),
      negative:Object.freeze(facts.filter(f=>f.direction<0).map(f=>f.claimId).sort()),
      positive:Object.freeze(facts.filter(f=>f.direction>0).map(f=>f.claimId).sort()),
      pending:Object.freeze([]),conflicts:Object.freeze(conflicts),interpretations:Object.freeze([])});
  }
  function* iterate(start=0,end=rows.length){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>rows.length||start>end)throw RangeError('BAD_RANGE');
    build(end);
    const state=restore(start),version=rows.length;
    let from=snapshot(state);
    for(let i=start;i<end;i++){
      if(version!==rows.length)throw Error('HISTORY_CHANGED');
      const row=rows[i],{details,state:next}=deltas[i];
      state.set(row.eventId,next);
      const to=snapshot(state);
      const {subjectKey,topic,recordedDay,type,...rest}=details;
      yield {subjectKey,topic,recordedDay,type,from,to,...structuredClone(rest),millis:row.millis,ordinal:row.ordinal};
      from=to;
    }
  }
  function revision(i){return structuredClone(iterate(i,i+1).next().value);}
  return {append,build:()=>build(),revision,iterate,exportRows:()=>structuredClone([...byId.values()]),
    stats:()=>({size:rows.length,checkpoints:points.length-1,indexed:deltas.length,rebuilt})};
}
