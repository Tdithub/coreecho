import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {coordinate,position,compare,strictView} from '../person-view/strict.mjs';
import {sources,replay} from '../volition-v203/replay.mjs';

const raw=readFileSync(new URL('scenario.json',import.meta.url));
if(createHash('sha256').update(raw).digest('hex')!=='4b39378f303c2d5b91e569211575171c6466a9ed905ad7963d87db52d4f2f742') throw Error('SOURCE_CHANGED');
const {scope,target,records,cases,clocks}=JSON.parse(raw);
const prior=sources(1), readPrior=replay(1);

// Select source records, never a precomputed outcome. Only the closed fixture is allowed.
export function select(ids) {
  if(!Array.isArray(ids) || new Set(ids).size!==ids.length) throw Error('BAD_SELECTION');
  const rows=records.filter(r=>ids.includes(r.operationId));
  if(rows.length!==ids.length) throw Error('BAD_SELECTION');
  return structuredClone(rows);
}

function assess(d, history) {
  if(history.unresolved.id!==target.question || !same(history.scope,scope)) throw Error('BAD_QUESTION');
  const claims=[target.positive,target.negative];
  const reports=d.history.filter(r=>r.assertionKind==='report');
  const detailFacts=d.facts.filter(f=>f.eventId===target.event && claims.includes(f.claimId));
  if(detailFacts.length>1) throw Error('CONFLICTING_PROOFS');
  const proof=detailFacts[0]?.sources[0];
  let verification=null;
  if(proof) {
    if(detailFacts[0].sources.length!==1 || proof.sourceType!=='verification' || proof.derivedFrom!=null ||
       proof.occurredDay!==target.day || history.evidence.roots.includes(proof.rootId) ||
       reports.some(r=>r.rootId===proof.rootId)) throw Error('BAD_PROOF');
    verification={id:proof.operationId,event:proof.eventId,claim:proof.claimId,root:proof.rootId,
      occurred:proof.occurredDay,recorded:position(proof),text:proof.text};
  }
  if(d.statements.length!==reports.length || d.allegations.length!==reports.length) throw Error('UNBOUND_REPORT');
  const statements=reports.map((r,i)=>{
    const a=r.allegation, status=d.allegations[i];
    if(a.eventId!==target.event || a.occurredDay!==target.day || !claims.includes(a.claimId) ||
        !same(d.statements[i],[r.eventId,r.claimId,r.rootId,r.speakerKey,r.text]) ||
        status.eventId!==a.eventId || status.claimId!==a.claimId) throw Error('UNBOUND_REPORT');
    // A conflicting statement is retained, not rewritten as a corrected fact.
    const comparison=!proof?'unverified':proof.claimId===a.claimId?'matches':'inconsistent';
    if(status.status!==(comparison==='matches'?'supported':'pending')) throw Error('BAD_STATUS');
    return {id:r.operationId,speaker:r.speakerKey,root:r.rootId,claim:a.claimId,recorded:position(r),
      text:r.text,status:status.status,comparison};
  });
  const distinct=new Set(statements.map(r=>r.claim));
  const detail=proof?'verified':distinct.size===2?'disputed':distinct.size?'unverified':'unknown';
  const subject=proof || statements.length ? {event:target.event,day:target.day,time:target.time} : {};
  // None of these sources establishes the full set of reasons. No auto-closure.
  return {question:target.question,...subject,detail,
    statements,statementRoots:[...new Set(statements.map(r=>r.root))],verification,
    pending:d.pending,allReasons:'open'};
}

export function follow(ids, rows=select(ids)) {
  const allowed=[...prior,...select(ids)].sort((a,b)=>compare(position(a),position(b)));
  const view=strictView([...prior,...rows],scope);
  return (...time)=>{
    if(time.length!==3) throw Error('BAD_CLOCK');
    const cutoff=coordinate(...time), history=readPrior(...time);
    const {decision:d}=view.asOf(...cutoff);
    if(!same(d.history,allowed.filter(r=>compare(position(r),cutoff)<=0)) || d.rejected.length) throw Error('INVALID_HISTORY');
    const old=strictView(prior,scope).asOf(...cutoff).decision;
    if(!same(d.historicalAffects,old.historicalAffects) || !same(d.interpretationHistory,old.interpretationHistory) ||
       !same(d.facts.filter(f=>f.eventId!==target.event),old.facts)) throw Error('HISTORY_CHANGED');
    const result=history.unresolved?assess(d,history):null;
    return {history,result,evidence:{claims:d.supported,events:d.events,roots:d.roots}};
  };
}

export function snapshots() {
  return Object.fromEntries(Object.entries(cases).map(([name,ids])=>{
    const at=follow(ids);
    return [name,clocks.map(clock=>at(...clock))];
  }));
}
if(import.meta.main) console.log(JSON.stringify(snapshots(),null,2));
