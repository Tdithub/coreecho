// Internal offline computation. Only group() returns material for a public projection.
import {createView} from './cognition.mjs';
import {normalize,standalone} from './replay.mjs';
import {followUp} from './evidence.mjs';
import {counterPairs,chooseFocus} from './isolation.mjs';

const valid=s=>typeof s==='string' && s.trim()!=='' && s.trim()===s;
export const validScope=(person,topic)=>valid(person)&&valid(topic)&&
  person!=='legacy:unassigned'&&topic!=='legacy:unclassified';
const snapshot=v=>({stance:v.stance,accepted:v.acceptance,negative:v.negative,positive:v.positive,
  pending:v.allegations.filter(a=>a.status==='pending'),conflicts:v.conflicts,interpretations:v.interpretationHistory});

export function describe(before,after,added,scope){
  const excluded=[];
  const knownRoots=new Set(before.roots);
  const correction=after.correctionAudit.filter(a=>added.some(r=>r.operationId===(a.record.id??a.record.operationId)));
  for(const r of added){
    const id=r.operationId;
    if(after.inactiveSourceIds.includes(id))excluded.push([id,'REVOKED_CLAIM']);
    else if(r.derivedFrom)excluded.push([id,'DERIVED',r.derivedFrom]);
    else if(r.rootId&&knownRoots.has(r.rootId))excluded.push([id,'SHARED_ROOT',r.rootId]);
    if(r.rootId)knownRoots.add(r.rootId);
  }
  const interpreted=after.interpretationHistory.length>before.interpretationHistory.length;
  const type=correction.some(c=>c.status==='APPLIED')?'correction':
    interpreted&&added.every(r=>r.assertionKind==='interpretation')?'reflection':
    correction.length?'rejected-correction':added.every(r=>r.derivedFrom)?'retelling':'observation';
  return {...scope,recordedDay:added[0].recordedDay,type,from:snapshot(before),to:snapshot(after),
    operations:added.map(r=>[r.operationId,r.visibility??'private']),visibility:'internal',
    excluded,correction,rejected:after.rejected.filter(([id])=>added.some(r=>r.operationId===id)),
    revokedSources:after.inactiveSourceIds.filter(id=>!before.inactiveSourceIds.includes(id))};
}

export function engine(input,{subjects,topics}){
  const people=new Set(subjects),issues=new Set(topics),quarantine=[],groups=new Map();
  const scopeKey=(person,topic)=>JSON.stringify([person,topic]);
  const allowed=(person,topic)=>validScope(person,topic)&&people.has(person)&&issues.has(topic);
  for(const r of structuredClone(input)){
    if(!allowed(r.subjectKey,r.topic)){quarantine.push(r);continue;}
    const k=scopeKey(r.subjectKey,r.topic);
    if(!groups.has(k))groups.set(k,[]);
    groups.get(k).push(r);
  }
  function select({subjectKey,topic}){
    if(!allowed(subjectKey,topic))throw Error('UNKNOWN_SCOPE');
    const scope={subjectKey,topic};
    const events=normalize(groups.get(scopeKey(subjectKey,topic))??[]);
    const rows=events.filter(r=>r.action!=='recall');
    const model=createView(rows,scope);
    // Same-day rows later in the ordered stream were not yet known at recall.
    let known=0;
    for(const r of events){
      if(r.action==='recall')model.recall(r.target,r.recordedDay,known);
      else known++;
    }
    const visible=createView(rows.filter(standalone),scope);
    function at(asOf,signals={}){
      const decision=model.at(asOf);
      const examined=counterPairs(decision.facts);
      return {decision,examined,counterEvidenceConsidered:examined.length>0,
        focus:signals.priorImpression===undefined?null:chooseFocus(decision.facts,signals),
        plan:signals.speakerReliability===undefined||!decision.statements.length?null:followUp(signals)};
    }
    function revisions(asOf){
      // Replay prefixes only on demand. Same-day operations retain input order.
      const history=model.at(asOf).history;
      let before=createView([],scope).at(asOf);
      const log=[];
      for(let i=0;i<history.length;i++){
        const row=history[i];
        const after=createView(history.slice(0,i+1),scope).at(row.recordedDay);
        log.push(describe(before,after,[row],scope));
        before=after;
      }
      return log;
    }
    return {at,revisions,group:asOf=>visible.at(asOf).facts.map(f=>({text:f.sources[0].text}))};
  }
  return {select,quarantine};
}
