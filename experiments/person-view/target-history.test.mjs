import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {serialize,deserialize} from 'node:v8';
import {mixed,reopen} from './mixed.mjs';
import {strictView} from './strict.mjs';
import {viewpoint} from './viewpoint.mjs';

const scope={subjectKey:'person:prefix',topic:'reliability.appointment'};
const a={...scope,operationId:'a',claimId:'miss',eventId:'meet',rootId:'ra',occurredDay:1,recordedDay:1,
  millis:100,ordinal:1,assertionKind:'verified',claimStatus:'supported',sourceType:'verification',
  speakerKey:'self',text:'虚构失约',direction:-1,visibility:'private'};
const fix={...a,operationId:'b',claimId:'moved',rootId:'rb',ordinal:3,link:['correction','a'],
  supersedesClaimIds:['miss'],reason:'模拟核验',direction:0,text:'模拟改期'};
const report={...a,operationId:'s',ordinal:4,claimId:'said',eventId:'speech',direction:0,assertionKind:'report',
  allegation:{eventId:'meet',claimId:'miss',occurredDay:1,claimStatus:'pending'}};
const digest=b=>createHash('sha256').update(b).digest('hex');

test('撤销之后才出现同根转述，不能抹掉独立核验与已生效的撤销',()=>{
  const h=mixed([a,fix],scope).extend([report]);
  const v=h.current(1).decision;
  assert.deepEqual(v.supported,['moved']);assert.deepEqual(v.inactiveSourceIds,['a']);
  assert.equal(v.correctionAudit[0].status,'APPLIED');
  assert.deepEqual(h.asOf(1),strictView([report,fix,a],scope).asOf(1));
  assert.deepEqual(h.current(1,100,3).decision.correctionAudit,v.correctionAudit);
});
test('同根转述先于纠正时，被排除的目标不能取得撤销资格',()=>{
  const v=strictView([a,{...report,ordinal:2},fix],scope).asOf(1).decision;
  assert.deepEqual(v.supported,[]);assert.deepEqual(v.inactiveSourceIds,[]);
  assert.equal(v.correctionAudit[0].status,'UNKNOWN_TARGET');
});
test('旧规则缓存只读取原始行，不能继续使用旧核验快照',()=>{
  const data=deserialize(mixed([a,fix,report],scope).encode());
  delete data.rules;data.changes=[];data.points=[];
  const buf=serialize(data);
  const v=reopen(buf,digest(buf),scope).asOf(1);
  assert.equal(v.revisions.length,3);assert.deepEqual(v.decision.supported,['moved']);
});
test('观点失效的原始时刻可追溯，未通过的作者版本不能解除待复核',()=>{
  const first={...scope,id:'v1',previous:null,recordedDay:1,millis:100,ordinal:2,author:'self',reason:'原始记录',text:'先确认',
    refs:[{...scope,eventId:'meet',claimId:'miss',rootId:'ra',operationId:'a'}]};
  const bad={...first,ordinal:5,id:'v2',previous:'v1',reason:'只有理由变化'};
  const v=viewpoint({scope,rows:[a,fix,report],authorEntries:[first,bad]}).review(1);
  assert.deepEqual(v.reviewSince,[1,100,3]);assert.equal(v.current,null);
  assert.deepEqual(v.basis.withdrawn,first.refs);assert.deepEqual(v.rejected,[['v2','INVALID_BASIS']]);
});
