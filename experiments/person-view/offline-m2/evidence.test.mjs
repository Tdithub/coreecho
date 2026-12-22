import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {replay,followUp,assess} from './evidence.mjs';
import {openLab} from '../offline-m1-151/lab14.mjs';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const raw=readFileSync(new URL('fixture.json',import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),'2daaf8f1b53efe79b4db81c5ccdcc6b8c8edd83835cd27b0f97a4fe9a86f99e2');
const f=JSON.parse(raw);
const spec=id=>f.cases.find(c=>c.id===id);
const b=spec('M2-E02'),s=spec('M2-E06');
function inputs(c){
  return c.rows.map(([operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,metadata])=>
    ({...f.defaults,operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,...metadata}));
}
const direct=inputs(b),reported=inputs(s);
const copies=b.retellings.items.map(([operationId,sourceType,text])=>({...direct[0],operationId,sourceType,text,
  recordedDay:b.retellings.day,derivedFrom:b.retellings.source}));
const rows=[...direct,...copies];
const run=(x,asOf)=>replay(x,{subjectKey:f.defaults.subjectKey,topic:f.defaults.topic,asOf});
function compare(out,c){
  assert.deepEqual(f.countFields.map(k=>out[k]),c.counts,'absolute counts');
  for(const k of ['events','roots','supported','negative','positive','sourceCount','derivedCount','verifiedAppointmentEventCount','pending']){
    if(Object.hasOwn(c,k))assert.deepEqual(out[k],c[k],k);
  }
  assert.deepEqual(out.facts.map(x=>x.claimId).sort(),c.supported,'actual facts');
  assert.deepEqual(out.rejected,[]);
}
test('E02 首次、十份复述、独立核验、新事件、共根事件逐档核对',()=>{
  assert.equal(copies.length,10);
  const checks=new Map();
  for(const c of b.checks){
    const out=run(rows,c.day);compare(out,c);
    const actual=out.facts.flatMap(x=>x.sources);
    const sortById=a=>a.slice().sort((l,r)=>l.operationId.localeCompare(r.operationId));
    assert.deepEqual(sortById(actual),sortById(rows.filter(x=>x.recordedDay<=c.day)));
    for(const fact of out.facts){
      assert.equal(fact.status,'supported');
      assert.ok(fact.sources.every(x=>x.claimId===fact.claimId&&x.eventId===fact.eventId));
      assert.deepEqual(fact.rootIds,[...new Set(fact.sources.map(x=>x.rootId))].sort());
    }
    const acceptance=out.facts.map(x=>[x.claimId,x.status,x.rootIds]);
    if(c.sameCredibilityAsDay)assert.deepEqual(acceptance,checks.get(c.sameCredibilityAsDay));
    checks.set(c.day,acceptance);
    assert.deepEqual(out.sharedRoots,c.sharedRoot?[c.sharedRoot]:[]);
    if(c.sharedRoot)assert.equal(out.sharedRoots.length===0,c.independentEvidencePair);
  }
});
test('E02 操作重放不膨胀；同号不同正文报冲突',()=>{
  assert.deepEqual(run([...rows,...rows],5),run(rows,5));
  assert.throws(()=>run([...rows,{...direct[0],text:'另一种内容'}],5),/OP_CONFLICT/);
});
test('E02 换证据根或缺失来源的复述不算核验',()=>{
  const out=run([direct[0],{...copies[0],rootId:'other'},{...copies[1],derivedFrom:'absent'}],2);
  assert.deepEqual(out.roots,['rb1']);assert.equal(out.sourceCount,1);
  assert.deepEqual(out.rejected,[['d01','BROKEN_LINEAGE'],['d02','BROKEN_LINEAGE']]);
});
test('E02 同主张相反说法不靠数量决定事实',()=>{
  const out=run([direct[0],...copies,{...direct[1],direction:1}],3);
  assert.equal(out.unresolvedConflicts,1);assert.equal(out.activeNegative,0);assert.equal(out.activePositive,0);
  assert.equal(out.facts[0].status,'conflicted');
});
function verifyReport(out,c){
  compare(out,c);
  assert.deepEqual(out.statements,s.everyCheck.statements);
  assert.equal(out.verifiedStatementCount,s.everyCheck.verifiedStatementCount);
  assert.deepEqual(out.allegations,[{eventId:'es1',claimId:'cs2',status:c.subjectClaimStatus}]);
  if(c.day===6)assert.deepEqual(out.facts[0].sources,[reported[1]]);
}
function validateConsumption(plans){
  for(const [a,b] of [['S1','S2'],['S3','S4']]){
    assert.notEqual(plans[a].firstRequest,plans[b].firstRequest,'speaker path');
    assert.equal(plans[a].phrasing,plans[b].phrasing);
  }
  for(const [a,b] of [['S1','S3'],['S2','S4']]){
    assert.notEqual(plans[a].phrasing,plans[b].phrasing,'liking path');
    assert.equal(plans[a].firstRequest,plans[b].firstRequest);
  }
}
const plansFor=fn=>Object.fromEntries(s.variants.map(([id,speakerReliability,likingNet])=>[id,fn({speakerReliability,likingNet})]));
test('E06 四组核对两时点：关注方向和问法可变，事实采信不变',()=>{
  for(const c of s.checks){
    const query={subjectKey:f.defaults.subjectKey,topic:f.defaults.topic,asOf:c.day};
    const groups=plansFor(signals=>assess(reported,query,signals));
    validateConsumption(Object.fromEntries(Object.entries(groups).map(([id,v])=>[id,v.plan])));
    const results=Object.values(groups).map(v=>v.evidence);
    assert.equal(results.length,4);
    for(const out of results){verifyReport(out,c);assert.deepEqual(out,results[0]);}
  }
});
test('E06 用乙的陈述根冒充独立签到记录，仍然待核实',()=>{
  const out=run([reported[0],{...reported[1],rootId:'rs1'}],6);
  assert.deepEqual(out.rejected,[['s2','STATEMENT_ROOT']]);assert.deepEqual(out.pending,['cs2']);
  assert.equal(out.activeNegative,0);assert.deepEqual(out.facts,[]);
});
test('E06 相同主张号但另一事件的核验不解除待定',()=>{
  const out=run([reported[0],{...reported[1],eventId:'other'}],6);
  assert.deepEqual(out.pending,['cs2']);assert.equal(out.allegations[0].status,'pending');
});
test('E06 反证：忽略任一变量、提前读取、空事实列表均应触发断言',()=>{
  assert.throws(()=>validateConsumption(plansFor(x=>followUp({...x,speakerReliability:0}))),/speaker path/);
  assert.throws(()=>validateConsumption(plansFor(x=>followUp({...x,likingNet:0}))),/liking path/);
  const out=run(reported,6);
  assert.throws(()=>verifyReport(out,s.checks[0]),/absolute counts/);
  assert.throws(()=>verifyReport({...out,facts:[]},s.checks[1]),/actual facts/);
});

test('M1 合成历史写入后关闭再打开，按各截止日重算两组结果',()=>{
  for(const [inputs,c] of [[rows,b],[reported,s]]){
    const path=join(mkdtempSync(join(tmpdir(),'ce-m2-fake-')),'lab.db');
    const db=openLab(path,{create:true});
    try{
      const ops=inputs.map(r=>({type:'page',id:r.operationId,operationId:r.operationId,
        subject:r.subjectKey,topic:r.topic,baseRevision:0,recordedAt:Date.UTC(2026,0,r.recordedDay,12),
        occurredAt:Date.UTC(2026,0,r.occurredDay,12),body:JSON.stringify(r)})).sort((a,b)=>a.recordedAt-b.recordedAt);
      assert.ok(db.batch(ops).every(Boolean));assert.ok(db.batch(ops).every(x=>x===false));
    }finally{db.close();}
    const reopened=openLab(path);
    try{
      for(const check of c.checks){
        const v=reopened.at(f.defaults.subjectKey,f.defaults.topic,Date.UTC(2026,0,check.day,12));
        const back=inputs.map(r=>v.get(r.operationId)).filter(Boolean).map(r=>JSON.parse(r.body));
        assert.equal(back.length,v.count);
        assert.deepEqual(run(back,check.day),run(inputs,check.day));
      }
    }finally{reopened.close();}
  }
});
