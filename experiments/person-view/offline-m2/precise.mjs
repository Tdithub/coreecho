// One scoped synthetic history. The caller supplies verified source facts separately.
import {isDeepStrictEqual} from 'node:util';
const valid=s=>typeof s==='string' && s.trim()!=='' && s.trim()===s;
export function project(scope,records,asOf,targetAllowed=()=>true){
  if(scope.length!==3 || !scope.every(valid) || !Number.isSafeInteger(asOf)) throw Error('INVALID_QUERY');
  const [subject,topic,event]=scope;
  const seen=new Map(), facts=[], audit=[], revoked=new Set();
  for(const input of records.filter(r=>r.day<=asOf).sort((a,b)=>a.day-b.day)){
    const r=structuredClone(input);
    if(!valid(r.id)){audit.push({record:r,status:'INVALID_ID'});continue;}
    if(seen.has(r.id)){
      if(!isDeepStrictEqual(seen.get(r.id),r)) audit.push({record:r,status:'OP_CONFLICT'});
      continue;
    }
    seen.set(r.id,r);
    const reject=status=>{audit.push({record:r,status});};
    if(r.subject!==subject||r.topic!==topic||r.event!==event){reject('WRONG_SCOPE');continue;}
    if(!valid(r.claim)||!valid(r.root)||!Number.isSafeInteger(r.day)||!Number.isSafeInteger(r.occurred)||r.occurred>r.day){reject('INVALID_ROW');continue;}
    if(r.type==='fact'){
      if(r.derived && !facts.some(p=>p.id===r.derived&&p.claim===r.claim&&p.root===r.root&&p.effect===r.effect)){
        reject('INVALID_DERIVATION');continue;
      }
      facts.push(r);continue;
    }
    if(r.type!=='correction'||r.verified!==true||r.kind!=='direct'||r.source!=='verification'||r.derived!=null||!valid(r.basis)||r.effect!==0){reject('UNVERIFIED');continue;}
    if(!Array.isArray(r.targets)||!r.targets.length){reject('NO_TARGETS');continue;}
    if(r.targets.includes(r.claim)){reject('SELF');continue;}
    // Requiring a fresh correcting claim and already known targets gives a DAG.
    if(facts.some(p=>p.claim===r.claim)){reject('CLAIM_REUSE');continue;}
    // Array.prototype.some skips holes. The iteration that commits the
    // revocations does not, so validate the same dense sequence first.
    const targets=Array.from(r.targets);
    if(new Set(targets).size!==targets.length||targets.some(id=>!valid(id)||!facts.some(p=>p.claim===id&&targetAllowed(p,r)))){reject('UNKNOWN_TARGET');continue;}
    if(r.link!=null&&!facts.some(p=>p.id===r.link&&r.targets.includes(p.claim)&&targetAllowed(p,r))){reject('LINK_MISMATCH');continue;}
    for(const target of r.targets) revoked.add(target);
    facts.push(r);audit.push({record:r,status:'APPLIED',identities:r.targets.map(t=>[...scope,t])});
  }
  const live=facts.filter(p=>!revoked.has(p.claim));
  const ids=(rows,k)=>[...new Set(rows.map(r=>r[k]))].sort();
  return {audit,facts,summary:{corrected:[...revoked].sort(),negative:ids(live.filter(r=>r.effect<0),'claim'),
    positive:ids(live.filter(r=>r.effect>0),'claim'),activeSources:ids(live.filter(r=>r.effect!==0),'id'),
    supported:ids(live,'claim'),roots:ids(facts,'root')}};
}
