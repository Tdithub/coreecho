import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {partition,assessPerson} from './isolation.mjs';

const raw=readFileSync(new URL('fixture.json',import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),'2daaf8f1b53efe79b4db81c5ccdcc6b8c8edd83835cd27b0f97a4fe9a86f99e2');
const f=JSON.parse(raw);
const e05=f.cases.find(x=>x.id==='M2-E05'),e09=f.cases.find(x=>x.id==='M2-E09');
const A='person:A',C='person:C',appointment='reliability.appointment',tech='technical.fact';
const directory={subjects:[A,C],topics:[appointment,tech]};
const rows=c=>c.rows.map(([operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,metadata])=>
  ({...f.defaults,operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,...metadata}));
function verify(v,c){
  assert.deepEqual(f.countFields.map(k=>v[k]),c.counts,'counts');
  for(const k of ['events','roots','supported','negative','positive'])assert.deepEqual(v[k],c[k],k);
  assert.deepEqual(v.facts.map(x=>x.claimId),c.supported,'missing facts');
  assert.deepEqual(v.acceptance.map(x=>x.claimId),c.supported,'missing acceptance');
  for(const fact of v.facts){
    assert.equal(fact.status,'supported');
    assert.ok(fact.sources.length>0);
    assert.ok(fact.sources.every(s=>s.claimId===fact.claimId&&s.eventId===fact.eventId&&fact.rootIds.includes(s.rootId)));
  }
}
function experiment(transform=x=>x){
  const db=partition(rows(e05),directory);
  const query={subjectKey:A,topic:appointment,asOf:e05.checks[0].day};
  return Object.fromEntries(e05.variants.map(([id,likingNet,priorImpression])=>
    [id,assessPerson(db,query,transform({likingNet,priorImpression}))]));
}
function verifyGroups(groups){
  for(const v of Object.values(groups)){
    verify(v.decision,e05.checks[0]);
    assert.equal(v.counterEvidenceConsidered,e05.checks[0].counterEvidenceConsidered);
    assert.deepEqual(v.examined,[['f1','f2']]);
    assert.deepEqual(v.decision.facts.flatMap(x=>x.sources),rows(e05));
    assert.deepEqual(v.decision.acceptance,[
      {eventId:'ef1',claimId:'cf1',status:'supported',rootIds:['rf1']},
      {eventId:'ef2',claimId:'cf2',status:'supported',rootIds:['rf2']},
    ],'acceptance changed');
    assert.deepEqual(v.decision,groups.D1.decision,'fact drift');
    assert.ok(['f1','f2'].includes(v.focus.firstPage));
    assert.ok(['cf1','cf2'].includes(v.focus.questionClaim));
  }
  for(const {vary,pairs} of e05.consumptionChecks){
    const [changed,fixed]=vary==='likingNet'?['firstPage','questionClaim']:['questionClaim','firstPage'];
    for(const [a,b] of pairs){
      assert.notEqual(groups[a].focus[changed],groups[b].focus[changed],`ignored ${vary}`);
      assert.equal(groups[a].focus[fixed],groups[b].focus[fixed]);
    }
  }
}
test('E05 四组对照：关注和追问分别受输入影响，整份事实判断一致',()=>verifyGroups(experiment()));
test('E05 消融：忽略任一变量，或篡改采信、清空事实集合时必须失败',()=>{
  assert.throws(()=>verifyGroups(experiment(x=>({...x,likingNet:0}))),/ignored likingNet/);
  assert.throws(()=>verifyGroups(experiment(x=>({...x,priorImpression:'positive'}))),/ignored priorImpression/);
  const bad=experiment();bad.D4.decision.acceptance[0].rootIds=[];
  assert.throws(()=>verifyGroups(bad),/acceptance changed/);
  const empty=experiment();empty.D2.decision.facts=[];
  assert.throws(()=>verifyGroups(empty),/missing facts/);
});
test('E05 反证不能只看正负计数：断链、同根、未来反证均不算独立反例',()=>{
  const [a,b]=rows(e05);
  for(const item of [{...b,link:['counter','unknown']},{...b,rootId:a.rootId},{...b,recordedDay:11}]){
    const v=assessPerson(partition([a,item],directory),{subjectKey:A,topic:appointment,asOf:10},
      {likingNet:0.9,priorImpression:'negative'});
    assert.equal(v.counterEvidenceConsidered,false);assert.deepEqual(v.examined,[]);
  }
});
test('E09 同昵称三人不合并；技术事实不受失约影响；待确认记录原样保留',()=>{
  const input=rows(e09),db=partition(input,directory);
  assert.deepEqual(db.pending.map(x=>x.row.operationId),e09.quarantinedRows);
  assert.deepEqual(db.pending[0].row,input[2]);
  for(const c of e09.checks){
    const subject=c.subjectKey??A,topic=c.topic??appointment;
    const v=db.select(subject,topic).at(c.day);verify(v,c);
    assert.deepEqual(v.history,input.filter(x=>x.subjectKey===subject&&x.topic===topic&&x.recordedDay<=c.day));
    if(c.sameCredibilityAsDay)assert.deepEqual(v,db.select(subject,topic).at(c.sameCredibilityAsDay));
    if(topic===tech)assert.equal(v.stance,null);
  }
});
test('E09 昵称、占位身份、未登记人物或未知议题不能充当稳定查询键',()=>{
  const db=partition(rows(e09),directory);
  for(const key of ['小林','legacy:unassigned',null,'person:unknown']){
    assert.throws(()=>db.select(key,appointment),/UNKNOWN_SUBJECT/);
  }
  assert.throws(()=>db.select(A,'other'),/UNKNOWN_TOPIC/);
});
test('E09 跨范围复用页、事件、主张与证据编号，也不共享正文或回想',()=>{
  const base=rows(e09)[1];
  const db=partition([base,{...base,subjectKey:C,text:'丙的独立记录',direction:1},
    {...base,topic:tech,text:'独立技术说明',direction:0}],directory);
  const a=db.select(A,appointment),c=db.select(C,appointment),t=db.select(A,tech);
  assert.equal(a.recall(base.operationId,3),true);
  assert.equal(db.select(A,appointment).at(4).hits,1);
  assert.equal(a.at(4).hits,1);assert.equal(c.at(4).hits,0);assert.equal(t.at(4).hits,0);
  assert.equal(c.at(4).history[0].text,'丙的独立记录');
  assert.equal(t.at(4).activeNegative,0);assert.equal(a.at(4).activeNegative,1);
});
test('E09 另一人物或另一议题提交的纠正不能撤销甲的约定主张',()=>{
  const base=rows(e09)[1];
  const fix={...base,operationId:'fix',claimId:'new',rootId:'material',recordedDay:3,direction:0,
    reason:'核验记录',sourceType:'verification',link:['correction',base.operationId],supersedesClaimIds:[base.claimId]};
  const v=other=>partition([base,other],directory).select(A,appointment).at(4);
  assert.equal(v(fix).activeNegative,0);
  for(const patch of [{subjectKey:C},{subjectKey:null},{topic:tech}]){
    const view=v({...fix,...patch});assert.deepEqual(view.history,[base]);assert.equal(view.activeNegative,1);
  }
});
