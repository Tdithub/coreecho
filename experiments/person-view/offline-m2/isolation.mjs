// Offline E05/E09. This is an internal view, not a public reply renderer.
import {createView} from './cognition.mjs';

const key=(subject,topic)=>JSON.stringify([subject,topic]);
const valid=s=>typeof s==='string' && !!s && s.trim()===s;
const assigned=s=>valid(s)&&s!=='legacy:unassigned';
const classified=s=>valid(s)&&s!=='legacy:unclassified';

// Trust an explicit identity directory only. Never index a nickname or use a
// placeholder as an identity. Keep the review queue out of per-person results.
export function partition(rows,{subjects,topics}){
  const people=new Set(subjects), issues=new Set(topics);
  const buckets=new Map(),views=new Map(),pending=[];
  function reason(subject,topic){
    if(!assigned(subject)||!people.has(subject))return 'UNKNOWN_SUBJECT';
    if(!classified(topic)||!issues.has(topic))return 'UNKNOWN_TOPIC';
  }
  for(const row of structuredClone(rows)){
    const error=reason(row.subjectKey,row.topic);
    if(error){pending.push({reason:error,row});continue;}
    const k=key(row.subjectKey,row.topic);
    if(!buckets.has(k))buckets.set(k,[]);
    buckets.get(k).push(row);
  }
  return {
    pending:structuredClone(pending),
    select(subjectKey,topic){
      const error=reason(subjectKey,topic);
      if(error)throw new Error(error);
      const k=key(subjectKey,topic);
      if(!views.has(k))views.set(k,createView(buckets.get(k)??[],{subjectKey,topic}));
      return views.get(k);
    },
  };
}

// A counterexample requires an actual link to a previously known, opposite
// fact from a different event, not just two non-zero contribution counts.
export function counterPairs(facts){
  const pages=new Map();
  for(const f of facts)for(const s of f.sources)pages.set(s.operationId,s);
  const pairs=[];
  for(const s of pages.values()){
    if(s.link?.[0]!=='counter')continue;
    const earlier=pages.get(s.link[1]);
    if(!earlier || earlier.recordedDay>s.recordedDay || earlier.direction*s.direction!==-1 ||
       earlier.eventId===s.eventId || earlier.rootId===s.rootId)continue;
    pairs.push([earlier.operationId,s.operationId]);
  }
  return pairs;
}

// The two inputs choose what to look at first and what to question. They do
// not alter the population, order or status of facts used for the assessment.
export function chooseFocus(facts,{likingNet,priorImpression}){
  if(!Number.isFinite(likingNet)||Math.abs(likingNet)>1||!['positive','negative'].includes(priorImpression)){
    throw new Error('BAD_SIGNALS');
  }
  const first=[...facts].sort((a,b)=>(b.direction-a.direction)*likingNet)[0];
  const contrary=priorImpression==='positive'?-1:1;
  const question=facts.find(f=>f.direction===contrary);
  return {firstPage:first?.sources[0].operationId??null,questionClaim:question?.claimId??null};
}

export function assessPerson(store,{subjectKey,topic,asOf},signals){
  const decision=store.select(subjectKey,topic).at(asOf);
  const examined=counterPairs(decision.facts);
  return {decision,examined,counterEvidenceConsidered:examined.length>0,focus:chooseFocus(decision.facts,signals)};
}
