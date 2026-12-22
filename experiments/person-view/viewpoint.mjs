// Offline only. Author entries and release records must come from separate,
// trusted channels. Neither is inferred from the contents of a memory.
import {isDeepStrictEqual} from 'node:util';
import {strictView} from './strict.mjs';

const text=s=>typeof s==='string' && s.trim()===s && s.length>0;
const requireThat=(ok,why)=>{if(!ok)throw Error(why)};
const when=r=>[r.recordedDay,r.millis,r.ordinal];
const checked=([d,ms=86399999,n=Number.MAX_SAFE_INTEGER])=>{
  requireThat(Number.isInteger(d)&&d>=1&&d<=31&&Number.isInteger(ms)&&ms>=0&&ms<86400000&&Number.isSafeInteger(n)&&n>=0,'BAD_CLOCK');
  return [d,ms,n];
};
const timed=r=>when(r).every(Number.isSafeInteger)&&r.recordedDay>=1&&r.recordedDay<=31&&r.millis>=0&&r.millis<86400000&&r.ordinal>=0;
const cmp=(a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2];
const key=r=>JSON.stringify([r.eventId,r.claimId,r.rootId,r.operationId]);
const sameScope=(a,b)=>a.subjectKey===b.subjectKey&&a.topic===b.topic;
const lookup=(view,refs)=>{
  const live=new Set(view.facts.flatMap(f=>f.sources.map(key)));
  return refs.filter(ref=>!live.has(key(ref)));
};

// A missing source is not necessarily a retraction. Distinguish an explicit
// withdrawal from conflicting verification and from an unexplained absence.
function inspectBasis(decision,refs){
  const result={supported:[],withdrawn:[],disputed:[],unavailable:[]};
  const live=new Set(decision.facts.flatMap(f=>f.sources.map(key)));
  const withdrawn=new Set(decision.inactiveSourceIds);
  const disputes=new Set(decision.conflicts.flatMap(f=>f.sources.map(key)));
  const seen=new Set();
  for(const ref of refs){
    const k=key(ref);
    if(seen.has(k))continue;
    seen.add(k);
    if(withdrawn.has(ref.operationId))result.withdrawn.push(ref);
    else if(disputes.has(k))result.disputed.push(ref);
    else if(live.has(k))result.supported.push(ref);
    else result.unavailable.push(ref);
  }
  return result;
}

export function viewpoint({rows,scope,authorEntries=[],releases=[]}){
  requireThat(text(scope.subjectKey)&&scope.subjectKey!=='legacy:unassigned'&&
    text(scope.topic)&&scope.topic!=='legacy:unclassified','UNKNOWN_SCOPE');
  scope=structuredClone(scope);
  const unique=new Map();
  for(const row of rows.filter(r=>sameScope(r,scope))){
    requireThat(text(row.operationId)&&timed(row),'BAD_SOURCE');
    if(unique.has(row.operationId)&&!isDeepStrictEqual(unique.get(row.operationId),row))throw Error('OP_CONFLICT');
    unique.set(row.operationId,row);
  }
  const history=structuredClone([...unique.values()]).sort((a,b)=>cmp(when(a),when(b)));
  const base=strictView(history,scope);
  const registry=structuredClone(releases);
  const versions=structuredClone(authorEntries.filter(r=>sameScope(r,scope))).sort((a,b)=>cmp(when(a),when(b)));

  function review(...cutoff){
    cutoff=checked(cutoff);
    const {decision,revisions}=base.asOf(...cutoff);
    const accepted=[],rejected=[],seen=new Map();
    let lastTime=null,knownRoots=new Set();
    for(const v of versions){
      requireThat(timed(v),'BAD_CLOCK');
      const time=when(v);
      if(cmp(time,cutoff)>0)continue;
      if(!text(v.id)||!text(v.text)||!text(v.reason)||v.author!=='self'){
        rejected.push([v.id,'AUTHOR_ENTRY_REQUIRED']);continue;
      }
      if(seen.has(v.id)){
        if(!isDeepStrictEqual(seen.get(v.id),v))throw Error('REVISION_CONFLICT');
        continue;
      }
      // A different ID at the same exact position is not an ordered revision.
      requireThat(!lastTime||cmp(lastTime,time)!==0,'AMBIGUOUS_REVISION_ORDER');
      lastTime=time;
      seen.set(v.id,v);
      const previous=accepted.at(-1);
      if(v.previous!==(previous?.id??null)||previous&&cmp(when(previous),time)>=0){
        rejected.push([v.id,'STALE_PARENT']);continue;
      }
      const then=base.asOf(...time).decision;
      if(!Array.isArray(v.refs)||!v.refs.length||v.refs.some(ref=>!ref||!sameScope(ref,scope))||
         lookup(then,v.refs).length||v.refs.some(ref=>{
           const src=then.history.find(x=>key(x)===key(ref));
           return !src||cmp(when(src),time)>=0;
         })){
        rejected.push([v.id,'INVALID_BASIS']);continue;
      }
      accepted.push(v);
      knownRoots=new Set(then.roots);
    }
    const last=accepted.at(-1);
    const basis=inspectBasis(decision,last?.refs??[]);
    const invalid=last?lookup(decision,last.refs):[];
    // Review status belongs to an author version, not a read session. A later
    // return of evidence cannot erase a gap in its support since authorship.
    const gap=last&&revisions.find(r=>cmp(when(r),when(last))>0&&last.refs.some(ref=>
      !r.to.accepted.some(f=>f.eventId===ref.eventId&&f.claimId===ref.claimId&&f.rootIds.includes(ref.rootId))));
    const state=!last?'unwritten':invalid.length||gap?'needs_review':'authored';
    // A new source page alone is not new evidence. Compare against the roots
    // already known when the latest accepted opinion was written.
    const changed=last?decision.facts.filter(f=>f.sources.some(r=>
      cmp(when(r),when(last))>0&&!r.derivedFrom&&!knownRoots.has(r.rootId))) : [];
    return structuredClone({state,current:state==='authored'?last:null,history:accepted,invalid,basis,
      reviewSince:gap?when(gap):null,
      newEvidence:changed.map(f=>[f.eventId,f.claimId]),rejected,decision});
  }

  // Never adapt internal text for publication. Emit only separately cleared,
  // dated observations, not allegations or conclusions about reliability.
  function express(context,...cutoff){
    cutoff=checked(cutoff);
    const {scene,privacy,person,audience}=context;
    if(!text(person)||!text(audience)||!((scene==='group'&&privacy==='public')||
      (scene==='direct'&&privacy==='private'&&person===audience)))return [];
    const safe=[];
    for(const source of history){
      if(cmp(when(source),cutoff)>0||source.derivedFrom!=null||source.link!=null||Object.hasOwn(source,'supersedesClaimIds')||
         ![source.eventId,source.claimId,source.rootId,source.speakerKey].every(text)||
         !Number.isInteger(source.occurredDay)||source.occurredDay<1||source.occurredDay>source.recordedDay||
         !text(source.text)||source.unknownOccurredAt||source.interpretation||
         source.assertionKind!=='verified'||source.claimStatus!=='supported'||source.direction!==0||
         !['original','verification'].includes(source.sourceType)||!['private','public'].includes(source.visibility))continue;
      if(privacy==='public'&&source.visibility!=='public')continue;
      const grants=registry.filter(g=>timed(g)&&g.scene===scene&&g.audience===audience&&
        g.kind==='dated-observation'&&isDeepStrictEqual(g.source,source)&&cmp(when(g),cutoff)<=0&&cmp(when(g),when(source))>=0);
      if(grants.length!==1)continue;
      safe.push({kind:'historical-observation',day:source.occurredDay,text:source.text});
    }
    return safe;
  }
  // Rank only. A speaker match must not change ownership of a claim.
  function recallOrder(person,...cutoff){
    requireThat(text(person),'BAD_PERSON');
    return review(...cutoff).decision.history.sort((a,b)=>Number(b.speakerKey===person)-Number(a.speakerKey===person)||cmp(when(b),when(a)))
      .map(r=>r.operationId);
  }
  return {review,express,recallOrder};
}
