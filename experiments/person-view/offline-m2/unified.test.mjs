import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {engine} from './unified.mjs';

function locked(name,hash){
  const bytes=readFileSync(new URL(name,import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return JSON.parse(bytes);
}
const f=locked('fixture.json','2daaf8f1b53efe79b4db81c5ccdcc6b8c8edd83835cd27b0f97a4fe9a86f99e2');
const exact=locked('e03-v02.json','993487a50cbf1f4bf03005f0685ca5f19b35c28d1c9fd558cf608f53cab1a927');
const directory={subjects:['person:A','person:C'],topics:['reliability.appointment','technical.fact']};
const scope={subjectKey:'person:A',topic:'reliability.appointment'};
const model=rows=>engine(rows,directory).select(scope);
const recall=(target,recordedDay,i)=>({...scope,operationId:`recall:${target}:${i}`,action:'recall',target,occurredDay:recordedDay,recordedDay});
function expand(c){
  const rows=c.rows.map(([operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,m])=>({
    ...f.defaults,operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,sourceType:'verification',...m}));
  if(c.retellings){
    const base=rows.find(r=>r.operationId===c.retellings.source);
    for(const [operationId,sourceType,text] of c.retellings.items)rows.push({...base,operationId,sourceType,text,
      recordedDay:c.retellings.day,derivedFrom:base.operationId});
  }
  if(c.recallInput){
    let n=0;
    for(const [d,total] of c.recallInput.cumulative)while(n<total)rows.push(recall(c.recallInput.target,d,++n));
  }
  return rows;
}
const group=n=>expand(f.cases[n-1]);
const sorted=a=>[...a].sort();
function verifyFacts(v,c){
  assert.deepEqual(f.countFields.map(k=>v[k]),c.counts,'counts');
  for(const k of ['events','roots','supported','negative','positive','pending'])if(c[k])assert.deepEqual(sorted(v[k]),sorted(c[k]),k);
  assert.deepEqual(sorted(v.facts.map(x=>x.claimId)),sorted(c.supported),'actual facts');
  for(const a of v.facts){
    assert.equal(a.status,'supported');assert.ok(a.sources.length);
    assert.deepEqual(sorted(new Set(a.sources.map(s=>s.rootId))),sorted(a.rootIds));
    for(const s of a.sources){assert.equal(s.eventId,a.eventId);assert.equal(s.claimId,a.claimId);}
  }
  assert.deepEqual(v.acceptance,v.facts.map(({eventId,claimId,status,rootIds})=>({eventId,claimId,status,rootIds})),'acceptance');
  for(const k of ['sourceCount','derivedCount','stance','interpretationHistory','attempts','hits','verifiedAppointmentEventCount',
    'verifiedStatementCount','statements','historicalAffects','fullTrust','globalTrust','inactiveSourceIds']){
    if(Object.hasOwn(c,k))assert.deepEqual(v[k],c[k],k);
  }
  if(c.sharedRoot)assert.deepEqual(v.sharedRoots,[c.sharedRoot]);
  if(c.subjectClaimStatus)assert.equal(v.allegations[0].status,c.subjectClaimStatus);
  if(c.corrected)assert.deepEqual(v.correctionAudit.flatMap(a=>a.identities.map(t=>t[3])),c.corrected);
  if(c.correctionTrace){const r=v.correctionAudit[0].record;assert.deepEqual([r.targets[0],r.claim,r.root,r.day,r.basis],c.correctionTrace);}
  if(c.unknownTimeRows)assert.deepEqual(v.history.filter(r=>r.unknownOccurredAt).map(r=>[r.operationId,r.occurredDay,true]),c.unknownTimeRows);
}
for(const c of f.cases)test(`统一入口 ${c.id}`,()=>{
  const rows=expand(c),db=engine(rows,directory);
  assert.deepEqual(db.quarantine.map(r=>r.operationId),c.quarantinedRows??[]);
  const variants=c.variants?.map(v=>Object.fromEntries(c.variantFields.map((k,i)=>[k,v[i]])))??[{}];
  for(const point of c.checks){
    const check={...c.everyCheck,...point};
    const q={subjectKey:check.subjectKey??scope.subjectKey,topic:check.topic??scope.topic};
    const h=db.select(q),v=h.at(check.day).decision;
    verifyFacts(v,check);
    const original=rows.filter(r=>!r.action&&r.subjectKey===q.subjectKey&&r.topic===q.topic&&r.recordedDay<=check.day)
      .sort((a,b)=>a.recordedDay-b.recordedDay).map(r=>({...r,occurredDay:r.occurredDay??r.importDay}));
    assert.deepEqual(v.history,original,'history');
    for(const fact of v.facts)for(const s of fact.sources)assert.deepEqual(s,original.find(r=>r.operationId===s.operationId));
    if(check.sameCredibilityAsDay)assert.deepEqual(v.acceptance,h.at(check.sameCredibilityAsDay).decision.acceptance);
    if(c.recallInput)assert.equal(v.strength[c.recallInput.target]??0,check.hits);
    const results={};
    for(const signals of variants){
      const out=h.at(check.day,signals);results[signals.id]=out;
      assert.deepEqual(out.decision,v,'signal drift');
      if(check.counterEvidenceConsidered)assert.deepEqual(out.examined,[['f1','f2']]);
    }
    for(const {vary,pairs} of c.consumptionChecks??[])for(const [a,b] of pairs){
      const field=vary==='likingNet'?'firstPage':'questionClaim';
      assert.notEqual(results[a].focus[field],results[b].focus[field]);
    }
    if(c.variantFields?.includes('speakerReliability')){
      for(const [a,b] of [['S1','S2'],['S3','S4']])assert.notEqual(results[a].plan.firstRequest,results[b].plan.firstRequest);
      for(const [a,b] of [['S1','S3'],['S2','S4']])assert.notEqual(results[a].plan.phrasing,results[b].plan.phrasing);
    }
    for(const order of c.replays??[]){
      const h2=model(order.map(id=>rows.find(r=>r.operationId===id)));
      assert.deepEqual(h2.at(check.day).decision,v);
    }
  }
  for(const q of c.groupQueries??[]){
    const h=db.select(scope),before=h.at(q.day);
    assert.deepEqual(h.group(q.day),q.exactPublicFacts);
    assert.equal(JSON.stringify(h.group(q.day)),JSON.stringify(model(rows.filter(r=>!c.samePublicWithoutRows.includes(r.operationId))).group(q.day)));
    assert.deepEqual(h.at(q.day),before);
  }
});

test('统一入口重新核验精确纠正 a–l',()=>{
  for(const [name,patch,status] of exact.tests){
    const rows=group(3),op=rows[4];
    for(const [k,v] of Object.entries(patch)){
      if(k==='link')op.link=v?['correction',v]:null;
      else op[({subject:'subjectKey',event:'eventId',kind:'assertionKind',targets:'supersedesClaimIds'})[k]??k]=v;
    }
    if(name==='j')rows.push({...op});
    if(name==='l')rows.push({...rows[1],operationId:'c6',recordedDay:6,text:exact.late.text});
    const v=model(rows).at(name==='k'?4:6).decision;
    assert.deepEqual(v.negative,status==='APPLIED'?['B']:['A','B'],name);
    if(op.subjectKey!==scope.subjectKey||op.topic!==scope.topic||status==='NOT_YET_VISIBLE'){
      assert.deepEqual(v.correctionAudit,[]);
      assert.ok(!v.history.some(r=>r.operationId===op.operationId));
    }else assert.equal(v.correctionAudit[0].status,status,name);
  }
});

test('连续经历：复述、纠正、反思、转述、回想和反证在同一份历史上重算',()=>{
  const records=group(3),[report]=group(6);
  const thought={...group(4)[1],eventId:'ec1',link:['reinterpret','c5']};
  const positive={...group(1)[1],link:['counter','c4']};
  const recalls=Array.from({length:100},(_,i)=>recall('c1',7,i));
  const h=model([...records,report,thought,...recalls,positive]);
  const at=d=>h.at(d,{likingNet:0.9,priorImpression:'positive',speakerReliability:0.9}).decision;
  assert.deepEqual(at(4).negative,['A','B']);assert.deepEqual(at(4).pending,['cs2']);
  assert.deepEqual(at(5).inactiveSourceIds,['c1','c2','c3']);assert.deepEqual(at(5).negative,['B']);
  assert.deepEqual(at(6).acceptance,at(5).acceptance);assert.equal(at(6).interpretationHistory.length,1);
  assert.equal(at(7).hits,100);assert.deepEqual(at(7).facts,at(6).facts);
  assert.equal(at(8).stance,'reconsidering');assert.deepEqual(at(8).positive,['ca2']);
  const log=h.revisions(8);
  assert.equal(log.find(x=>x.type==='correction').correction[0].record.basis,'核对原始改期记录');
  assert.equal(log.filter(x=>x.excluded.some(y=>y[1]==='DERIVED')).length,2);
  assert.equal(log.find(x=>x.type==='reflection').to.interpretations.length,1);
  assert.equal(log.at(-1).from.stance,'cautious');assert.equal(log.at(-1).to.stance,'reconsidering');
  assert.ok(log.every(x=>x.visibility==='internal'&&x.topic===scope.topic));
  assert.equal(log.at(-1).to.pending[0].status,'pending');
});

test('连续经历：私密核验只改变内部修订记录，不改变独立的公开历史',()=>{
  const rows=group(10);const publicFact={...rows[3],recordedDay:1,occurredDay:1};
  const h=model([publicFact,...rows.slice(0,3)]);
  assert.equal(h.at(4).decision.activeNegative,1);assert.equal(h.at(6).decision.activeNegative,0);
  assert.deepEqual(h.group(6),[{text:publicFact.text}]);assert.deepEqual(h.group(4),h.group(6));
  assert.deepEqual(h.group(6),model([publicFact]).group(6));
});

test('修订日志：核实后移出待定，冲突时保留相反依据并移出已采纳集合',()=>{
  const [statement,verified]=group(6);
  const contrary={...verified,operationId:'other',recordedDay:7,rootId:'other-root',text:'独立相反证据',direction:1};
  const log=model([statement,verified,contrary]).revisions(7);
  assert.equal(log[0].to.pending[0].claimId,'cs2');
  assert.deepEqual(log[1].to.pending,[]);
  assert.deepEqual(log[1].to.accepted[0].rootIds,['rs2']);
  assert.deepEqual(log[2].to.accepted,[]);
  assert.deepEqual(log[2].to.conflicts[0].rootIds,['other-root','rs2']);
});
