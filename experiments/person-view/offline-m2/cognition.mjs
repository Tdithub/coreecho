// Offline, January 2026. This is a scoped view, not a general reputation score.
import {isDeepStrictEqual} from 'node:util';
import {replay} from './evidence.mjs';
import {project} from './precise.mjs';

const day=n=>Number.isInteger(n)&&n>=1&&n<=31;
const valid=x=>typeof x==='string' && x.length>0 && x===x.trim();
const identity=x=>JSON.stringify([x.eventId,x.claimId]);
const isCorrection=r=>Object.hasOwn(r,'supersedesClaimIds')||r.link?.[0]==='correction';

function correctionView(rows,accepted,query){
  const removed=new Set(),audit=[],approved=new Set();
  // Reconstruct target eligibility at each correction, not at query end.
  // Rows were sorted by the caller, including millisecond and ordinal ties.
  const firstReport=new Map(),rank=new Map(),historical=new Set(accepted);
  rows.forEach((r,i)=>{
    rank.set(r.operationId,i);
    if(r.assertionKind==='report'&&!isCorrection(r)&&!firstReport.has(r.rootId))firstReport.set(r.rootId,i);
  });
  const eligible=(root,id)=>!firstReport.has(root)||rank.get(id)<firstReport.get(root);
  if(firstReport.size&&rows.some(r=>isCorrection(r)||r.assertionKind==='interpretation'||r.affect||r.interpretation)){
    const prior=rows.filter(r=>!isCorrection(r)&&r.assertionKind==='verified'&&
      firstReport.has(r.rootId)&&eligible(r.rootId,r.operationId));
    // Validate the original lineage too: rejected or broken pages are not
    // made eligible just because they predate a later statement.
    if(prior.length)for(const fact of replay(prior,query).facts){
      for(const src of fact.sources)historical.add(src.operationId);
    }
  }
  const knownPages=new Map();
  const groups=new Map();
  for(const r of rows){
    if(!isCorrection(r)&&!historical.has(r.operationId))continue;
    if(!groups.has(r.eventId))groups.set(r.eventId,[]);
    const correction=isCorrection(r);
    const entry={id:r.operationId,subject:r.subjectKey,topic:r.topic,event:r.eventId,claim:r.claimId,
      root:r.rootId,day:r.recordedDay,occurred:r.occurredDay,text:r.text,effect:r.direction,
      derived:r.derivedFrom,type:correction?'correction':'fact'};
    if(correction){
      const linked=knownPages.get(r.link?.[1]);
      if(linked && linked.eventId!==r.eventId){
        audit.push({record:structuredClone(r),status:'WRONG_SCOPE'});
        continue;
      }
      const validLink=r.link==null||(Array.isArray(r.link)&&r.link.length===2&&r.link[0]==='correction'&&valid(r.link[1]));
      Object.assign(entry,{kind:'direct',source:r.sourceType,basis:r.reason,
        verified:r.assertionKind==='verified' && r.claimStatus==='supported' && r.derivedFrom==null && validLink &&
          eligible(r.rootId,r.operationId) && valid(r.text) && valid(r.speakerKey),
        link:r.link?.[1],targets:r.supersedesClaimIds});
    }
    groups.get(r.eventId).push(entry);
    knownPages.set(r.operationId,r);
  }
  for(const [event,entries] of groups){
    if(!entries.some(r=>r.type==='correction'))continue;
    const result=project([query.subjectKey,query.topic,event],entries,query.asOf,
      (target,op)=>eligible(target.root,op.id));
    for(const item of result.audit){
      audit.push(item);
      if(item.status==='APPLIED')approved.add(item.record.id);
    }
    for(const claim of result.summary.corrected)removed.add(JSON.stringify([event,claim]));
  }
  return {removed,approved,audit,historical,eligible};
}

export function appointmentView(facts,topic){
  const result={stance:null,fullTrust:false,globalTrust:false};
  if(topic!=='reliability.appointment')return result;
  const negative=facts.filter(f=>f.direction<0);
  if(new Set(negative.map(f=>f.eventId)).size!==1)return result;
  const lastMiss=Math.max(...negative.flatMap(f=>f.sources.map(s=>s.occurredDay)));
  const usedRoots=new Set(negative.flatMap(f=>f.rootIds));
  const events=new Set(negative.map(f=>f.eventId));
  let later=0;
  for(const fact of facts){
    if(fact.direction<=0||events.has(fact.eventId))continue;
    if(!fact.sources.some(s=>s.occurredDay>lastMiss&&!s.derivedFrom&&!usedRoots.has(s.rootId)))continue;
    events.add(fact.eventId);
    for(const root of fact.rootIds)usedRoots.add(root);
    later++;
  }
  result.stance=later>=2?'partially_restored':later===1?'reconsidering':'cautious';
  return result;
}

export function createView(inputs,{subjectKey,topic}){
  if(!valid(subjectKey)||!valid(topic)||subjectKey==='legacy:unassigned')throw Error('BAD_SCOPE');
  const scoped=structuredClone(inputs.filter(r=>r.subjectKey===subjectKey&&r.topic===topic));
  const calls=[];
  function at(asOf,sourceLimit=scoped.length){
    if(!day(asOf))throw Error('BAD_TIME');
    const query={subjectKey,topic,asOf};
    const seen=new Map();
    for(const r of scoped.slice(0,sourceLimit)){
      if(!day(r.occurredDay)||!day(r.recordedDay))throw Error('BAD_TIME');
      if(r.occurredDay>asOf||r.recordedDay>asOf)continue;
      if(!valid(r.operationId))throw Error('BAD_ID');
      if(seen.has(r.operationId)&&!isDeepStrictEqual(seen.get(r.operationId),r))throw Error('OP_CONFLICT');
      seen.set(r.operationId,r);
    }
    const rows=[...seen.values()].sort((a,b)=>a.recordedDay-b.recordedDay);
    const base=rows.filter(r=>!isCorrection(r)&&r.assertionKind!=='interpretation');
    const history=replay(base,query);
    const accepted=new Set(history.facts.flatMap(f=>f.sources.map(s=>s.operationId)));
    const {removed,approved,audit,historical,eligible}=correctionView(rows,accepted,query);
    const sources=base.filter(r=>r.assertionKind==='report'||(accepted.has(r.operationId)&&!removed.has(identity(r))));
    // Approval is historical. A later verification can supersede this verification too.
    const approvedRows=rows.filter(r=>approved.has(r.operationId));
    const active=replay([...sources,...approvedRows.filter(r=>!removed.has(identity(r)))],query);
    const facts=active.facts.filter(f=>f.status==='supported');
    const interpretationHistory=[],historicalAffects=[],rejected=[...history.rejected,...active.rejected];
    const priorSources=new Map();
    for(const r of rows){
      if(historical.has(r.operationId)||approved.has(r.operationId))priorSources.set(r.operationId,r);
      // Experience belongs to the eligible original at recording time. A
      // copied diary may inherit its fields but is not a second experience.
      if(historical.has(r.operationId)&&r.derivedFrom==null){
        if(r.affect)historicalAffects.push([r.operationId,r.affect]);
        if(r.interpretation)interpretationHistory.push([r.operationId,r.recordedDay,r.interpretation]);
      }else if(r.assertionKind==='interpretation'){
        const source=priorSources.get(r.link?.[1]);
        if(isCorrection(r)||!Array.isArray(r.link)||r.link.length!==2||r.link[0]!=='reinterpret'||!source||
           !eligible(source.rootId,r.operationId)||source.eventId!==r.eventId||source.recordedDay>r.recordedDay||r.direction!==0||
           r.rootId!==null||r.claimId!==null||!valid(r.text)){
          rejected.push([r.operationId,'INVALID_REFLECTION']);continue;
        }
        interpretationHistory.push([r.operationId,r.recordedDay,r.text]);
      }
    }
    const counts=calls.filter(c=>c.when<=asOf);
    const strength=new Map();
    for(const c of counts)if(c.hit)strength.set(c.target,(strength.get(c.target)??0)+1);
    const allFacts=[...history.facts,...approvedRows.map(r=>({eventId:r.eventId,rootIds:[r.rootId]}))];
    const events=[...new Set(allFacts.map(f=>f.eventId))].sort();
    const roots=[...new Set(allFacts.flatMap(f=>f.rootIds))].sort();
    const allegations=active.allegations.map(a=>removed.has(identity(a))?{...a,status:'corrected'}:a);
    const inactive=rows.filter(r=>(historical.has(r.operationId)||approved.has(r.operationId))&&removed.has(identity(r)));
    return structuredClone({facts,events,roots,eventCount:events.length,rootCount:roots.length,
      statements:active.statements,verifiedStatementCount:active.verifiedStatementCount,
      verifiedAppointmentEventCount:active.verifiedAppointmentEventCount,allegations,
      pending:[...new Set(allegations.filter(a=>a.status==='pending').map(a=>a.claimId))].sort(),
      conflicts:active.facts.filter(x=>x.status==='conflicted'),sharedRoots:history.sharedRoots,
      sourceCount:accepted.size+approved.size,derivedCount:history.derivedCount,
      inactiveSourceIds:inactive.map(r=>r.operationId),
      verifiedClaimCount:facts.length,activeNegative:active.activeNegative,activePositive:active.activePositive,
      unresolvedConflicts:active.unresolvedConflicts,supported:active.supported,negative:active.negative,positive:active.positive,
      acceptance:facts.map(({eventId,claimId,status,rootIds})=>({eventId,claimId,status,rootIds})),
      historicalAffects,interpretationHistory,history:rows,correctionAudit:audit,rejected,
      ...appointmentView(facts,topic),attempts:counts.length,hits:counts.filter(c=>c.hit).length,
      strength:Object.fromEntries(strength),recallable:[...accepted,...approved]});
  }
  function recall(target,when,sourceLimit=scoped.length){
    if(!valid(target)||!day(when))throw Error('BAD_RECALL');
    if(calls.length&&calls.at(-1).when>when)throw Error('BACKDATED_RECALL');
    const hit=at(when,sourceLimit).recallable.includes(target);
    calls.push({target,when,hit});return hit;
  }
  return {at,recall};
}
