import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createView} from './cognition.mjs';
import {openLab} from '../offline-m1-151/lab14.mjs';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

function fixture(name,hash){
  const raw=readFileSync(new URL(name,import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'),hash);
  return JSON.parse(raw);
}
const f=fixture('fixture.json','2daaf8f1b53efe79b4db81c5ccdcc6b8c8edd83835cd27b0f97a4fe9a86f99e2');
const exact=fixture('e03-v02.json','993487a50cbf1f4bf03005f0685ca5f19b35c28d1c9fd558cf608f53cab1a927');
const spec=n=>f.cases.find(x=>x.id===`M2-E0${n}`);
const input=n=>spec(n).rows.map(([operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,meta])=>
  ({...f.defaults,operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,...meta}));
const create=rows=>createView(rows,{subjectKey:'person:A',topic:'reliability.appointment'});
function correctionRows(){
  const rows=input(3);
  assert.equal(exact.fix.verified,true);
  assert.equal(rows[4].operationId,exact.fix.id);
  rows[4].sourceType=exact.fix.source;
  return rows;
}

function check(view,c){
  assert.deepEqual(f.countFields.map(k=>view[k]),c.counts,'counts');
  for(const k of ['events','roots','supported','negative','positive','stance','interpretationHistory','attempts','hits']){
    if(Object.hasOwn(c,k))assert.deepEqual(view[k],c[k],k);
  }
  assert.deepEqual(view.facts.map(x=>x.claimId).sort(),c.supported,'actual facts');
  assert.deepEqual(view.acceptance.map(x=>x.claimId).sort(),c.supported,'acceptance');
  assert.ok(view.acceptance.every(x=>x.status==='supported'&&x.rootIds.length>0));
}
test('E01 三个时点逐档改观，旧感受和原始依据保留',()=>{
  const rows=input(1),model=create(rows),specA=spec(1);
  for(const c of specA.checks){
    const view=model.at(c.day);check(view,c);
    assert.deepEqual(view.history,rows.filter(r=>r.recordedDay<=c.day));
    assert.deepEqual(view.facts.flatMap(x=>x.sources),view.history);
    for(const k of ['historicalAffects','fullTrust','globalTrust'])assert.deepEqual(view[k],specA.everyCheck[k]);
  }
});
test('E01 复述、同根正面材料与早于失约的正例不能冒充第二次独立补救',()=>{
  const [a,b,c]=input(1);
  for(const extra of [{...b,operationId:'copy',recordedDay:15,derivedFrom:b.operationId},
    {...c,rootId:b.rootId},{...c,occurredDay:1}]){
    assert.equal(create([a,b,extra]).at(15).stance,'reconsidering');
  }
  const model=create([a,b,c]);
  assert.equal(model.at(7).stance,'cautious');assert.equal(model.at(14).stance,'reconsidering');
});
test('E04 新解释保留旧解释，不增加事实、不改变采信',()=>{
  const model=create(input(4)),[before,after]=spec(4).checks;
  const a=model.at(before.day),b=model.at(after.day);check(a,before);check(b,after);
  assert.deepEqual(a.acceptance,b.acceptance);assert.deepEqual(a.facts,b.facts);
  assert.deepEqual(a.interpretationHistory,b.interpretationHistory.slice(0,1));
  assert.equal(model.at(5).interpretationHistory.length,1);
});
test('E04 无根反思不能改为核验、跨事件绑定或撤销旧主张',()=>{
  const [fact,reflection]=input(4);
  for(const patch of [{direction:1},{rootId:'fake',claimId:'x'},{eventId:'other'},{link:['reinterpret','absent']},
    {supersedesClaimIds:[fact.claimId],verified:true,sourceType:'verification'}]){
    const v=create([fact,{...reflection,...patch}]).at(6);
    check(v,spec(4).checks[0]);assert.equal(v.rejected.length,1);
  }
});
test('E07 累计回想 0、10、100 次；强度单调上升，第二次独立失约才增加负面贡献',()=>{
  const s=spec(7),model=create(input(7)),target=s.recallInput.target,views=new Map();
  let total=0;
  for(const [day,n] of s.recallInput.cumulative){
    while(total<n){assert.equal(model.recall(target,day),true);total++;}
    views.set(day,model.at(day));
  }
  for(const c of s.checks){
    const v=model.at(c.day);check(v,c);
    assert.equal(v.strength[target]??0,c.hits);
    if(c.sameCredibilityAsDay){
      const old=views.get(c.sameCredibilityAsDay);
      assert.deepEqual(v.acceptance,old.acceptance);assert.deepEqual(v.facts,old.facts);
    }
    if(views.has(c.day))assert.deepEqual(v,views.get(c.day));
  }
});
test('E07 未命中、未知页和未来页不增加强度',()=>{
  const model=create(input(7));
  assert.equal(model.recall('h2',2),false);assert.equal(model.recall('none',2),false);
  const view=model.at(8);assert.equal(view.attempts,2);assert.equal(view.hits,0);assert.deepEqual(view.strength,{});
  assert.equal(model.at(1).attempts,0);
});
test('E03 × E07 纠正后旧页可回忆，但旧判断及后续复述不复活',()=>{
  const rows=correctionRows();
  const model=create([...rows,{...rows[1],recordedDay:6,operationId:'c6'}]);
  const before=model.at(4),after=model.at(5);
  check(before,spec(3).checks[0]);check(after,spec(3).checks[1]);
  assert.deepEqual(after.correctionAudit[0].identities,[['person:A','reliability.appointment','ec1','A']]);
  for(let i=0;i<100;i++)assert.ok(model.recall('c1',6));
  const current=model.at(6);check(current,spec(3).checks[1]);
  assert.deepEqual(current.acceptance,after.acceptance);assert.equal(current.history.length,6);
  assert.deepEqual(current.historicalAffects,[['c1','失望']]);assert.equal(current.strength.c1,100);
  assert.deepEqual(model.at(4),before);
});
test('E03 × E07 名单部分无效或关系冲突，反复回忆也不能授权纠正',()=>{
  for(const [name,patch,reason] of exact.tests.filter(([k])=>['c','i'].includes(k))){
    const rows=correctionRows(),op=rows[4];
    if(name==='c')op.supersedesClaimIds=patch.targets;
    else op.link=['correction',patch.link];
    const model=create(rows);model.recall('c1',6);
    const out=model.at(6);assert.equal(out.correctionAudit[0].status,reason);
    check(out,spec(3).checks[0]);
  }
});
test('E06 × E03 不能拿转述本身作为核验材料撤销事实',()=>{
  const rows=correctionRows();
  rows[4].rootId=input(6)[0].rootId;
  const view=create([...rows,input(6)[0]]).at(6);
  assert.equal(view.correctionAudit[0].status,'UNVERIFIED');
  check(view,spec(3).checks[0]);
});
test('M1 关闭重开后，按日读取经历、反思、回想操作并重建同一判断',()=>{
  for(const n of [1,4,7]){
    const rows=input(n), live=create(rows), trace=[];
    if(n===7){
      for(const [day,total] of spec(n).recallInput.cumulative){
        while(trace.length<total){
          const target=spec(n).recallInput.target;
          assert.ok(live.recall(target,day));
          trace.push({operationId:`hit-${trace.length}`,recordedDay:day,occurredDay:day,target});
        }
      }
    }
    const file=join(mkdtempSync(join(tmpdir(),'m2-replay-')),'fake.db');
    const db=openLab(file,{create:true});
    const stamp=d=>Date.UTC(2026,0,d,12);
    const ops=[...rows,...trace].map(r=>({type:'page',operationId:r.operationId,id:r.operationId,
      subject:f.defaults.subjectKey,topic:f.defaults.topic,occurredAt:stamp(r.occurredDay),recordedAt:stamp(r.recordedDay),
      baseRevision:0,body:JSON.stringify(r)})).sort((a,b)=>a.recordedAt-b.recordedAt);
    try{assert.ok(db.batch(ops).every(Boolean));}finally{db.close();}
    const reopened=openLab(file);
    try{
      for(const c of spec(n).checks){
        const v=reopened.at(f.defaults.subjectKey,f.defaults.topic,stamp(c.day));
        const known=ops.map(op=>v.get(op.id)).filter(Boolean).map(p=>JSON.parse(p.body));
        assert.equal(known.length,v.count);
        const restored=create(known.filter(r=>!r.target));
        for(const r of known.filter(r=>r.target))assert.ok(restored.recall(r.target,r.recordedDay));
        assert.deepEqual(restored.at(c.day),live.at(c.day));
      }
    }finally{reopened.close();}
  }
});
test('反例：计数正确但事实为空、忽略回想、过早改观都能被识别',()=>{
  const a=create(input(1)).at(8),c=spec(1).checks[1];
  assert.throws(()=>check({...a,facts:[]},c),/actual facts/);
  assert.throws(()=>check({...a,stance:'partially_restored'},c),/stance/);
  assert.throws(()=>check(create(input(7)).at(4),spec(7).checks[2]),/attempts/);
});
