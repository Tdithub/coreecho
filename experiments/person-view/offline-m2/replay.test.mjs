import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {openLab} from '../offline-m1-151/lab14.mjs';
import {timeline} from './replay.mjs';

const raw=readFileSync(new URL('fixture.json',import.meta.url));
assert.equal(createHash('sha256').update(raw).digest('hex'),'2daaf8f1b53efe79b4db81c5ccdcc6b8c8edd83835cd27b0f97a4fe9a86f99e2');
const f=JSON.parse(raw),e8=f.cases.find(x=>x.id==='M2-E08'),e10=f.cases.find(x=>x.id==='M2-E10');
const scope={subjectKey:f.defaults.subjectKey,topic:f.defaults.topic};
// In this trusted synthetic input only, verified tuples represent direct verification.
function rows(spec){
  return spec.rows.map(([operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,meta])=>({
    ...f.defaults,operationId,occurredDay,recordedDay,eventId,rootId,claimId,direction,text,
    sourceType:'verification',...meta}));
}
function verify(v,c){
  assert.deepEqual(f.countFields.map(k=>v[k]),c.counts,'counts');
  // Identity sets have no order. Sort copies, keeping duplicates visible.
  for(const k of ['events','roots','supported','negative','positive']){
    assert.equal(new Set(v[k]).size,v[k].length,`duplicate ${k}`);
    assert.deepEqual([...v[k]].sort(),[...c[k]].sort(),k);
  }
  assert.deepEqual(v.facts.map(x=>x.claimId).sort(),[...c.supported].sort(),'actual claims');
  assert.deepEqual(v.correctionAudit.flatMap(x=>x.identities.map(t=>t[3])),c.corrected??[]);
  assert.deepEqual(v.history.filter(r=>r.unknownOccurredAt).map(r=>[r.operationId,r.occurredDay,r.unknownOccurredAt]),c.unknownTimeRows??[]);
  if(c.preservedRows)assert.deepEqual(v.history.map(x=>x.operationId),c.preservedRows);
}
function verifySources(v,c,batch){
  const expected=batch.filter(r=>r.recordedDay<=c.day).map(r=>r.unknownOccurredAt?{...r,occurredDay:r.importDay}:r);
  assert.deepEqual(v.history,expected,'complete history');
  for(const claim of c.supported){
    const fact=v.facts.find(x=>x.claimId===claim);
    const original=expected.find(r=>r.claimId===claim);
    assert.deepEqual(fact.sources,[original],'source assignment');
    assert.equal(fact.eventId,original.eventId);
    assert.deepEqual(fact.rootIds,[original.rootId]);
    assert.equal(fact.direction,original.direction);
    assert.equal(fact.status,'supported');
  }
}
const inputs=rows(e8), days=e8.checks.map(c=>c.day);
test('E08 正序、倒序、重复输入按五个时点核对全部历史和判断',()=>{
  const results=e8.replays.map(order=>{
    const h=timeline(order.map(id=>inputs.find(x=>x.operationId===id)),scope);
    return e8.checks.map(c=>{
      const v=h.at(c.day);verify(v,c);verifySources(v,c,inputs);
      if(c.day<9)assert.doesNotMatch(JSON.stringify(v),/rt2|ct2|查阅改期记录|已协商改期/);
      if(c.day>=4)assert.deepEqual(v.historicalAffects,[['t1','失望']]);
      if(c.day>=9)assert.equal(v.correctionAudit[0].record.basis,'查阅改期记录');
      return v;
    });
  });
  assert.deepEqual(results[0],results[1]);assert.deepEqual(results[0],results[2]);
});
function restart(batch,queryDays){
  const cutoff=e8.restartAfterDay, file=join(mkdtempSync(join(tmpdir(),'e08-fake-')),'replay.db');
  const db=openLab(file,{create:true});
  try{
    for(const r of batch.filter(x=>x.recordedDay<=cutoff)){
      db.write({type:'page',id:r.operationId,operationId:r.operationId,subject:r.subjectKey,topic:r.topic,
        baseRevision:0,occurredAt:Date.UTC(2026,0,r.occurredDay,12),recordedAt:Date.UTC(2026,0,r.recordedDay,12),body:JSON.stringify(r)});
    }
  }finally{db.close();}
  const tail=batch.filter(r=>r.recordedDay>cutoff);
  return JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('restart.mjs',import.meta.url))],{
    input:JSON.stringify({file,scope,cutoff,days:queryDays,tail}),encoding:'utf8',timeout:15000,maxBuffer:8*1024*1024}));
}
test('E08 第 4 日落盘，另一进程只接收后续输入并从 M1 恢复',()=>{
  const child=restart(inputs,days);
  assert.deepEqual(child.restored,['t1']);
  child.views.forEach((v,i)=>verifySources(v,e8.checks[i],inputs));
  const live=timeline(inputs,scope);
  assert.deepEqual(child.views,JSON.parse(JSON.stringify(days.map(d=>live.at(d)))));
});
test('E08 重启前已有 201 页，窗口外的第一条仍可被后来核验精确纠正',()=>{
  const padding=Array.from({length:200},(_,i)=>({...inputs[0],operationId:`p${i}`,eventId:`e${i}`,
    claimId:`c${i}`,rootId:`r${i}`,text:`中性测试 ${i}`,direction:0,affect:null}));
  const batch=[inputs[0],...padding,inputs[1]];
  const {restored,views}=restart(batch,[4,9]);
  assert.equal(restored.length,201);assert.equal(restored[0],'t1');
  assert.deepEqual(views.map(v=>v.activeNegative),[1,0]);
  assert.equal(views[1].correctionAudit[0].status,'APPLIED');
  assert.deepEqual(views,JSON.parse(JSON.stringify([4,9].map(d=>timeline(batch,scope).at(d)))));
});
test('E08 同号异内容及缺少导入日均拒绝，不猜测缺失时间',()=>{
  assert.throws(()=>timeline([...inputs,{...inputs[0],text:'冲突'}],scope),/OP_CONFLICT/);
  assert.throws(()=>timeline([{...inputs[2],importDay:null}],scope),/BAD_IMPORT_TIME/);
  assert.equal(inputs[2].occurredDay,null);
});
const all=rows(e10), safe=all.filter(r=>!e10.samePublicWithoutRows.includes(r.operationId));
test('E10 私密核验改变内部结论，保留反思与最初的失望',()=>{
  const h=timeline(all,scope);
  for(const c of e10.checks){verify(h.at(c.day),c);verifySources(h.at(c.day),c,all);}
  assert.equal(h.at(4).activeNegative,1);
  assert.equal(h.at(5).activeNegative,0);
  assert.deepEqual(h.at(6).interpretationHistory,[['derived-page',6,'因家事才改变看法']]);
  assert.deepEqual(h.at(8).historicalAffects,[['z1','失望']]);
  assert.equal(h.at(6).history.find(x=>x.operationId==='hidden-page').basis,'私信确认改期');
});
function publicCheck(actual,expected){
  assert.deepEqual(actual,expected,'public shape or content');
  assert.equal(JSON.stringify(actual),JSON.stringify(expected));
}
test('E10 有无三条私密来源，完整公开结果逐字节相同，内部快照不变',()=>{
  const h=timeline(all,scope), baseline=timeline(safe,scope);
  for(const c of e10.groupQueries){
    const before=h.at(c.day), visible=h.group(c.day);
    publicCheck(visible,c.exactPublicFacts);publicCheck(visible,baseline.group(c.day));
    assert.deepEqual(h.at(c.day),before);
    if(visible.length)visible[0].text='改写返回值';
    publicCheck(h.group(c.day),c.exactPublicFacts);
  }
});
test('E10 误标公开的派生、二级派生、关系、摘要与未授权范围不能进入公开列表',()=>{
  const added=[{derivedFrom:'hidden-page'},{derivedFrom:'bad0'},{link:['supplement','hidden-page']},
    {summary:'私聊原因'},{visibility:'group'},{visibility:undefined},{subjectKey:'person:B'},{topic:'other'},
    {reason:'私聊原因'},{visibility:'private'}].map((meta,i)=>({...safe[0],text:`不可公开 ${i}`,
      operationId:`bad${i}`,claimId:`new${i}`,eventId:`event${i}`,rootId:`root${i}`,...meta}));
  publicCheck(timeline([...all,...added],scope).group(8),e10.groupQueries[1].exactPublicFacts);
});
test('E08/E10 故障注入：提前更正、漏掉公开事实、泄露计数或来源都必须失败',()=>{
  assert.throws(()=>verify(timeline(inputs,scope).at(9),e8.checks[2]),/counts/);
  const expected=e10.groupQueries[1].exactPublicFacts;
  for(const bad of [[],[{...expected[0],count:4}],[{...expected[0],reason:all[1].reason}],
    [{...expected[0],changedAt:5}],[{...expected[0],rootId:'hidden-root'}]]){
    assert.throws(()=>publicCheck(bad,expected),/public shape or content/);
  }
});
test('E08/E10 保留 ID 与计数，删原文或错配来源也必须失败',()=>{
  for(const [batch,c] of [[inputs,e8.checks.at(-1)],[all,e10.checks.at(-1)]]){
    const v=timeline(batch,scope).at(c.day);
    const missing=structuredClone(v);delete missing.history[0].text;
    assert.throws(()=>verifySources(missing,c,batch),/complete history/);
    const swapped=structuredClone(v);
    swapped.facts[0].sources=swapped.facts[1].sources;
    assert.throws(()=>verifySources(swapped,c,batch),/source assignment/);
  }
});
