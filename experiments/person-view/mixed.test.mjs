import {test} from 'node:test';
import assert from 'node:assert/strict';
import {strictView} from './strict.mjs';
import {mixed} from './mixed.mjs';

const scope={subjectKey:'person:mixed',topic:'reliability.appointment'};
const miss={...scope,operationId:'gate',eventId:'visit',claimId:'absence',rootId:'register',
  speakerKey:'self',occurredDay:1,recordedDay:2,millis:10,ordinal:1,assertionKind:'verified',
  claimStatus:'supported',sourceType:'verification',visibility:'public',direction:-1,text:'模拟缺席登记'};
const report={...miss,operationId:'heard',eventId:'talk',claimId:'said',rootId:'message',
  recordedDay:1,assertionKind:'report',speakerKey:'witness',visibility:'private',sourceType:'original',
  direction:0,text:'模拟转述缺席',allegation:{eventId:'visit',claimId:'absence',occurredDay:1,claimStatus:'pending'}};
const diary={...miss,operationId:'diary',ordinal:2,sourceType:'diary',derivedFrom:'gate',text:'模拟日记复述'};
const fix={...miss,operationId:'change',rootId:'email',claimId:'moved',recordedDay:3,ordinal:2,
  visibility:'private',direction:0,text:'模拟改期',reason:'邮件',link:['correction','gate'],supersedesClaimIds:['absence']};
const again={...fix,operationId:'cancel',rootId:'receipt',claimId:'cancelled',ordinal:4,
  text:'模拟取消',reason:'回执',link:['correction','change'],supersedesClaimIds:['moved']};
const recall=(target,ordinal)=>({...scope,operationId:`recall:${ordinal}`,action:'recall',target,
  occurredDay:3,recordedDay:3,millis:10,ordinal});

function compare(rows,registry=[],options){
  const cold=strictView(rows,scope,registry);
  const h=mixed(structuredClone(rows),scope,structuredClone(registry),options);
  const expected=cold.asOf(31).revisions;
  for(let i=expected.length-1;i>=0;i--)assert.deepEqual(h.revision(i),expected[i],`revision ${i}`);
  for(const i of [-1,expected.length])assert.throws(()=>h.revision(i),RangeError);
  function at(...cutoff){
    const out=h.asOf(...cutoff);
    assert.deepEqual(out,cold.asOf(...cutoff),`asOf ${cutoff}`);
    return out;
  }
  return {h,at};
}

test('转述同根不能自证，迟到的独立核验、日记复述和相反证据依次可见',()=>{
  const same={...miss,operationId:'copy',rootId:'message',recordedDay:1,ordinal:2};
  const contrary={...miss,operationId:'signed',rootId:'signature',direction:1,ordinal:3,text:'模拟签到'};
  const {at}=compare([contrary,diary,report,same,miss,diary],[],{interval:2});
  assert.equal(at(2).decision.unresolvedConflicts,1);
  assert.deepEqual(at(1,9).decision.history,[]);
  assert.deepEqual(at(1).decision.rejected,[['copy','STATEMENT_ROOT']]);
  assert.deepEqual(at(2,9).decision.pending,['absence']);
  assert.deepEqual(at(2,10,1).decision.pending,[]);
  assert.equal(at(2,10,2).decision.derivedCount,1);
});

test('共根的另一事件不算独立反证，跨事件反思与纠正均拒绝',()=>{
  const other={...miss,operationId:'next',eventId:'walk',claimId:'joined',occurredDay:2,
    direction:1,text:'模拟参加徒步',ordinal:2,link:['counter','gate']};
  const thought={...other,operationId:'thought',assertionKind:'interpretation',rootId:null,claimId:null,
    direction:0,ordinal:3,link:['reinterpret','next'],text:'模拟重新理解徒步'};
  const wrong={...thought,operationId:'wrong',ordinal:4,link:['reinterpret','gate']};
  const cross={...fix,link:['correction','next']};
  const {at}=compare([miss,other,thought,wrong,cross],[],{interval:2});
  assert.equal(at(2,10,2).decision.stance,'cautious');
  assert.equal(at(2,10,3).revisions.at(-1).type,'reflection');
  const {decision}=at(3);
  assert.deepEqual(decision.sharedRoots,[['register','visit','walk']]);
  assert.deepEqual(decision.rejected,[['wrong','INVALID_REFLECTION']]);
  assert.equal(decision.correctionAudit[0].status,'WRONG_SCOPE');
});

test('同毫秒回想只看当时前缀，不占修订号，连续纠正不复活原主张',()=>{
  const rows=[miss,diary,recall('change',1),fix,recall('change',3),again,recall('gate',5)];
  const {at}=compare(rows.reverse(),[],{interval:2});
  const end=at(3,10);
  assert.equal(end.revisions.length,4);
  assert.deepEqual(end.decision.strength,{change:1,gate:1});
  assert.deepEqual(end.decision.inactiveSourceIds,['gate','diary','change']);
  assert.equal(at(3,10,1).decision.hits,0);
  assert.deepEqual(at(3,10,2).decision.supported,['moved']);
  assert.equal(at(3,10,3).decision.hits,1);
  assert.deepEqual(at(3,10,4).decision.supported,['cancelled']);
  assert.equal(at(2).decision.attempts,0);
});

test('公开投影要求唯一且完全匹配的凭据，已授权复述和私密纠正不扩大范围',()=>{
  const rows=[report,miss,diary,fix];
  for(const registry of [[],[miss,miss],[{...miss,ordinal:0}],[diary,fix]]){
    assert.deepEqual(compare(rows,registry).at(3).group,[]);
  }
  const {at}=compare(rows,[miss,diary,fix]);
  assert.deepEqual(at(1).group,[]);
  assert.deepEqual(at(2,10,1).group,[{text:miss.text}]);
  assert.deepEqual(at(3).group,[{text:miss.text}]);
  assert.equal(at(3).decision.activeNegative,0);
});

test('改写返回值中的嵌套来源、公开文本、修订和导出行不影响再次读取',()=>{
  const {h,at}=compare([report,miss,diary,fix],[miss],{interval:2});
  const before=at(2),after=at(3);
  Reflect.set(before.decision.facts[0].sources[0],'text','污染');
  Reflect.set(before.group[0],'text','污染');
  Reflect.set(after.revisions.at(-1).correction[0].record.targets,0,'污染');
  Reflect.set(h.revision(1).operations[0],0,'污染');
  Reflect.set(h.exportRows().find(r=>r.operationId==='change').link,1,'污染');
  assert.deepEqual(h.revision(1).operations,[['gate','public']]);
  assert.deepEqual(h.exportRows().find(r=>r.operationId==='change').link,['correction','gate']);
  at(3);at(2);
});

test('仅用原始导出重建，未知发生日和回想保留，换间隔仍可倒查',()=>{
  const imported={...miss,occurredDay:null,unknownOccurredAt:true,importDay:1,visibility:'private'};
  const rows=[report,imported,diary,recall('gate',1),fix,again];
  const {h}=compare(rows,[],{interval:2});
  const raw=JSON.parse(JSON.stringify(h.exportRows()));
  assert.deepEqual(raw.find(r=>r.operationId==='gate'),imported);
  assert.equal(raw.filter(r=>r.action==='recall').length,1);
  const rebuilt=mixed(raw,scope,[],{interval:3}),cold=strictView(rows,scope);
  for(const cutoff of [[3],[3,10,1],[2],[1]])assert.deepEqual(rebuilt.asOf(...cutoff),cold.asOf(...cutoff));
  cold.asOf(3).revisions.forEach((rev,i)=>assert.deepEqual(rebuilt.revision(i),rev));
});
