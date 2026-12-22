import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mixed} from './mixed.mjs';
import {strictView} from './strict.mjs';

const scope={subjectKey:'person:merge',topic:'reliability.appointment'};
const miss={...scope,operationId:'gate',eventId:'visit',claimId:'absent',rootId:'log',
  occurredDay:1,recordedDay:2,millis:10,ordinal:2,speakerKey:'self',assertionKind:'verified',
  claimStatus:'supported',sourceType:'verification',visibility:'public',direction:-1,text:'模拟缺席'};
const walk={...miss,operationId:'walk',eventId:'park',claimId:'joined',rootId:'ticket',
  occurredDay:2,ordinal:4,direction:1,text:'模拟徒步'};
const meal={...walk,operationId:'meal',eventId:'dinner',claimId:'arrived',rootId:'bill',
  ordinal:6,text:'模拟聚餐'};
const diary={...miss,operationId:'diary',ordinal:5,sourceType:'diary',derivedFrom:'gate',text:'模拟复述'};
const thought={...miss,operationId:'thought',ordinal:7,assertionKind:'interpretation',
  claimId:null,rootId:null,direction:0,link:['reinterpret','gate'],visibility:'private',text:'模拟反思'};
const fix={...miss,operationId:'fix',ordinal:8,rootId:'mail',claimId:'moved',direction:0,
  link:['correction','gate'],supersedesClaimIds:['absent'],reason:'邮件',visibility:'private',text:'模拟改期'};
const recall=(target,ordinal)=>({...scope,operationId:`recall:${ordinal}`,action:'recall',target,
  occurredDay:2,recordedDay:2,millis:10,ordinal});

function counts(h,reused,rebuilt){
  const {reusedRows,rebuiltRows,revisions}=h.stats();
  assert.deepEqual({reusedRows,rebuiltRows,revisions},{reusedRows:reused,rebuiltRows:rebuilt,revisions:reused+rebuilt});
}

function compare(h,rows,registry=[]){
  const cold=strictView(rows,scope,registry);
  const end=h.asOf(31),expected=cold.asOf(31);
  assert.deepEqual(end,expected);
  assert.deepEqual([...h.iterate()],expected.revisions);
  expected.revisions.forEach((revision,i)=>assert.deepEqual(h.revision(i),revision,`revision ${i}`));
  for(const ordinal of [9,7,5,3,1,0,2,4,6,8]){
    const {decision,group,revisions}=cold.asOf(2,10,ordinal);
    assert.deepEqual(h.current(2,10,ordinal),{decision,group},`current ${ordinal}`);
    assert.deepEqual(h.asOf(2,10,ordinal),{decision,group,revisions},`asOf ${ordinal}`);
  }
  return end;
}

test('迟到转述通过共根和所指事件合并两组，第三组换修订号仍复用',()=>{
  const base=[meal,diary,walk,miss];
  const report={...walk,operationId:'heard',eventId:'talk',claimId:'said',ordinal:3,
    assertionKind:'report',sourceType:'original',direction:0,visibility:'private',text:'模拟转述',
    allegation:{eventId:'visit',claimId:'absent',occurredDay:1,claimStatus:'pending'}};
  const old=mixed(base,scope,[],{interval:2});
  const next=old.extend([report]);
  assert.equal(old.stats().components,3);
  assert.equal(next.stats().components,2);
  counts(next,1,4);
  assert.deepEqual(compare(next,[...base,report]).decision.rejected,[['walk','STATEMENT_ROOT']]);
  assert.deepEqual(compare(old,base).decision.rejected,[]);
});

test('乱序分批插入复述与反思，纠正重算整个依赖组，不重复计入已有操作',()=>{
  const first=mixed([meal,miss],scope,[],{interval:2}).extend([thought,diary,miss]);
  counts(first,1,3);
  const next=first.extend([fix,diary]);
  counts(next,1,4);
  const end=compare(next,[miss,diary,meal,thought,fix]);
  assert.deepEqual(end.revisions.map(r=>r.type),['observation','retelling','observation','reflection','correction']);
  assert.deepEqual(end.decision.inactiveSourceIds,['gate','diary']);
  assert.deepEqual(compare(first,[miss,diary,meal,thought]).decision.inactiveSourceIds,[]);
});

test('纯回想复用全部事实；补入迟到核验后旧回想只在核验之后命中',()=>{
  const calls=[recall('gate',3),recall('walk',5),recall('gate',1)];
  const first=mixed([walk,meal],scope).extend(calls);
  counts(first,2,0);
  const next=first.extend([miss]);
  counts(next,2,1);
  assert.deepEqual(compare(next,[walk,meal,...calls,miss]).decision.strength,{gate:1,walk:1});
  assert.deepEqual(compare(first,[walk,meal,...calls]).decision.strength,{walk:1});
  assert.equal(next.current(2,10,1).decision.hits,0);
  assert.equal(next.current(2,10,3).decision.hits,1);
});

test('新批次只公开凭据完全匹配的独立事实，不公开复述或私密纠正',()=>{
  const registry=[miss,diary,fix,{...meal,text:'另一份凭据'},
    {...miss,subjectKey:'person:other'},{...miss,topic:'other'}];
  const old=mixed([meal],scope,structuredClone(registry));
  const next=old.extend([fix,diary,miss]);
  counts(next,1,3);
  assert.deepEqual(compare(next,[meal,fix,diary,miss],registry).group,[{text:miss.text}]);
  assert.deepEqual(compare(old,[meal],registry).group,[]);
});

test('改写新增输入、旧批次输出与复用组的嵌套来源，不污染任一批次',()=>{
  const old=mixed([meal,miss],scope,[meal]);
  const extra=structuredClone([fix]);
  const next=old.extend(extra);
  assert.notEqual(next,old);
  Reflect.set(extra[0].link,1,'污染');
  Reflect.set(old.revision(1).operations[0],0,'污染');
  Reflect.set(old.asOf(2).group[0],'text','污染');
  Reflect.set(next.current(2).decision.facts.find(f=>f.eventId==='dinner').sources[0],'text','污染');
  Reflect.set(next.exportRows().find(r=>r.operationId==='fix').supersedesClaimIds,0,'污染');
  assert.deepEqual(old.exportRows(),[meal,miss]);
  assert.deepEqual(next.exportRows().find(r=>r.operationId==='fix'),fix);
  compare(old,[meal,miss],[meal]);
  compare(next,[meal,miss,fix],[meal]);
});
