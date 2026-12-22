// Synthetic E02/E06 only. No fixture, expected answers, or production storage imports.
import {isDeepStrictEqual} from 'node:util';

const check=(ok,code)=>{if(!ok)throw new Error(code)};
const id=x=>typeof x==='string' && x.length>0 && x===x.trim();
const day=x=>Number.isInteger(x)&&x>=1&&x<=31;
const key=(event,claim)=>JSON.stringify([event,claim]);
const unique=xs=>[...new Set(xs)].sort();

// A separate, observable follow-up plan. Neither parameter enters the facts path.
export function followUp({speakerReliability,likingNet}) {
  check(Number.isFinite(speakerReliability)&&speakerReliability>=0&&speakerReliability<=1 &&
    Number.isFinite(likingNet)&&Math.abs(likingNet)<=1,'BAD_SIGNAL');
  return {
    firstRequest:speakerReliability>0.5?'ask-for-original':'check-independent-log',
    phrasing:likingNet>0?'familiar-question':'neutral-question',
  };
}

export function assess(records,query,signals){
  const evidence=replay(records,query);
  return {evidence,plan:evidence.statements.length?followUp(signals):null};
}

export function replay(records,{subjectKey,topic,asOf}) {
  check(id(subjectKey)&&id(topic)&&day(asOf),'BAD_QUERY');
  const seen=new Map(), byId=new Map(), claims=new Map(), reports=[], rejected=[];
  const rows=records.filter(r=>r.subjectKey===subjectKey&&r.topic===topic);
  const known=rows.filter(r=>{
    check(day(r.occurredDay)&&day(r.recordedDay),'BAD_TIME');
    return r.occurredDay<=asOf && r.recordedDay<=asOf;
  }).sort((a,b)=>a.recordedDay-b.recordedDay);
  for(const r of known){
    check([r.operationId,r.eventId,r.rootId,r.claimId,r.speakerKey,r.text].every(id),'BAD_RECORD');
    if(seen.has(r.operationId)){
      check(isDeepStrictEqual(seen.get(r.operationId),r),'OP_CONFLICT');
      continue;
    }
    seen.set(r.operationId,r);
    if(r.assertionKind==='report'){
      const a=r.allegation;
      check(a&&id(a.eventId)&&id(a.claimId)&&day(a.occurredDay)&&a.occurredDay<=r.recordedDay &&
        a.claimStatus==='pending'&&r.claimStatus==='supported'&&r.direction===0,'BAD_REPORT');
      reports.push(r);
    }
  }
  const reportRoots=new Set(reports.map(r=>r.rootId));
  for(const r of seen.values()){
    if(r.assertionKind==='report')continue;
    const reject=reason=>rejected.push([r.operationId,reason]);
    if(r.assertionKind!=='verified'||r.claimStatus!=='supported'||![-1,0,1].includes(r.direction)){
      reject('NOT_VERIFIED');continue;
    }
    if(reportRoots.has(r.rootId)){reject('STATEMENT_ROOT');continue;}
    if(r.derivedFrom!=null || ['diary','anchor'].includes(r.sourceType)){
      const source=byId.get(r.derivedFrom);
      if(!source || ['eventId','claimId','rootId','occurredDay','direction'].some(k=>source[k]!==r[k])){
        reject('BROKEN_LINEAGE');continue;
      }
    }
    const k=key(r.eventId,r.claimId);
    if(!claims.has(k))claims.set(k,[]);
    claims.get(k).push(r);
    byId.set(r.operationId,r);
  }
  const facts=[];
  for(const group of claims.values()){
    const {eventId,claimId,direction}=group[0];
    const conflict=group.some(r=>r.direction!==direction);
    facts.push({eventId,claimId,status:conflict?'conflicted':'supported',direction:conflict?0:direction,
      // Acceptance is categorical; multiple retellings are never votes.
      rootIds:unique(group.map(r=>r.rootId)), sources:structuredClone(group)});
  }
  const supported=facts.filter(f=>f.status==='supported');
  const byDirection=n=>supported.filter(f=>f.direction===n);
  const events=unique(facts.map(f=>f.eventId));
  const roots=unique(facts.flatMap(f=>f.rootIds));
  const owners=new Map();
  for(const fact of facts)for(const root of fact.rootIds){
    if(!owners.has(root))owners.set(root,new Set());
    owners.get(root).add(fact.eventId);
  }
  const sharedRoots=roots.filter(root=>owners.get(root).size>1).map(root=>[root,...unique(owners.get(root))]);
  const allegations=reports.map(r=>{
    const {eventId,claimId,occurredDay}=r.allegation;
    const match=facts.find(f=>f.eventId===eventId&&f.claimId===claimId&&f.sources.some(s=>s.occurredDay===occurredDay));
    return {eventId,claimId,status:match?.status??'pending'};
  });
  return {
    facts,events,roots,sharedRoots,rejected,allegations,
    eventCount:events.length,rootCount:roots.length,verifiedClaimCount:supported.length,
    activeNegative:unique(byDirection(-1).map(f=>f.eventId)).length,
    activePositive:unique(byDirection(1).map(f=>f.eventId)).length,
    unresolvedConflicts:facts.length-supported.length,
    negative:byDirection(-1).map(f=>f.claimId).sort(),positive:byDirection(1).map(f=>f.claimId).sort(),
    supported:supported.map(f=>f.claimId).sort(),sourceCount:byId.size,
    derivedCount:[...byId.values()].filter(r=>r.derivedFrom!=null).length,
    pending:unique(allegations.filter(a=>a.status==='pending').map(a=>a.claimId)),
    verifiedStatementCount:reports.length,
    statements:reports.map(r=>[r.eventId,r.claimId,r.rootId,r.speakerKey,r.text]),
    verifiedAppointmentEventCount:topic==='reliability.appointment'?unique(supported.map(f=>f.eventId)).length:0,
  };
}
