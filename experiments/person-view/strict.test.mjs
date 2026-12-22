import {test} from 'node:test';
import assert from 'node:assert/strict';
import {strictView} from './strict.mjs';
const scope={subjectKey:'person:A',topic:'reliability.appointment'};
const first={...scope,operationId:'one',eventId:'appointment',claimId:'miss',rootId:'material',
  speakerKey:'self',occurredDay:1,recordedDay:1,millis:100,ordinal:1,assertionKind:'verified',claimStatus:'supported',
  sourceType:'verification',visibility:'public',direction:-1,text:'虚构公开约定未赴约'};
const correction={...first,operationId:'two',claimId:'rescheduled',rootId:'check',millis:200,ordinal:2,
  direction:0,text:'虚构改期',visibility:'private',reason:'双方记录',link:['correction','one'],supersedesClaimIds:['miss']};
const again={...correction,operationId:'three',rootId:'second-check',claimId:'new-correction',ordinal:3,
  text:'第二次重新核验',link:['correction','two'],supersedesClaimIds:['rescheduled']};
const expected=[{text:first.text}];
test('私密记录错标公开或伪装成无来源摘要，独立凭据不符时排除',()=>{
  for(const patch of [{text:'秘密'}, {operationId:'new',text:'摘要',sourceType:'original'},
    {visibility:undefined},{visibility:'unknown'},{derivedFrom:'unknown'},{link:['supplement','missing']}]){
    assert.deepEqual(strictView([{...first,...patch}],scope,[first]).asOf(1).group,[]);
  }
  assert.deepEqual(strictView([first],scope).asOf(1).group,[]);
  assert.deepEqual(strictView([first],scope,[first]).asOf(1).group,expected);
});
test('公私混合来源不扩大公开范围，私密核验不改变独立公开记录',()=>{
  const hidden={...first,operationId:'source2',ordinal:2,rootId:'another',text:'内部证据',visibility:'private'};
  const h=strictView([first,hidden,correction],scope,[first]);
  assert.deepEqual(h.asOf(1,100).group,expected);
  assert.equal(h.asOf(1,100).decision.rootCount,2);
  assert.deepEqual(h.asOf(1,200).group,expected);
  assert.equal(h.asOf(1,200).decision.activeNegative,0);
});
test('同日毫秒、同刻顺序、乱序与重放：纠正后再纠正不复活旧主张',()=>{
  const h=strictView([again,first,correction,again],scope);
  assert.deepEqual(h.asOf(1,99).decision.history,[]);
  assert.deepEqual(h.asOf(1,199).decision.supported,['miss']);
  assert.deepEqual(h.asOf(1,200,2).decision.supported,['rescheduled']);
  const out=h.asOf(1,200,3);
  assert.deepEqual(out.decision.supported,['new-correction']);
  assert.deepEqual(out.decision.inactiveSourceIds,['one','two']);
  assert.deepEqual(out.decision.roots,['check','material','second-check']);
  assert.deepEqual(out.revisions.map(x=>x.ordinal),[1,2,3]);
  assert.deepEqual(out,strictView([first,correction,again],scope).asOf(1));
});
test('时间顺序有歧义时拒绝猜测，迟到证据不提前出现',()=>{
  assert.throws(()=>strictView([first,{...correction,millis:100,ordinal:1}],scope).asOf(1),/AMBIGUOUS_ORDER/);
  const late=strictView([first,{...correction,recordedDay:3}],scope);
  assert.deepEqual(late.asOf(2).decision.supported,['miss']);
  assert.deepEqual(late.asOf(3).decision.supported,['rescheduled']);
});
