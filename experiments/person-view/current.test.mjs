import {test} from 'node:test';
import assert from 'node:assert/strict';
import {incremental} from './incremental.mjs';
import {strictView} from './strict.mjs';
import {replay} from './offline-m2/evidence.mjs';

const scope={subjectKey:'person:test',topic:'reliability.appointment'};
const base={...scope,operationId:'one',eventId:'meet',claimId:'miss',rootId:'r',
  speakerKey:'self',assertionKind:'verified',claimStatus:'supported',visibility:'public',sourceType:'verification',
  text:'合成签到记录',direction:-1,occurredDay:1,recordedDay:1,millis:100,ordinal:1};
const check={...base,operationId:'fix',claimId:'amended',rootId:'r2',recordedDay:2,
  text:'双方提前改期',direction:0,reason:'核对约定',visibility:'private',link:['correction','one'],supersedesClaimIds:['miss']};
const hit={...scope,action:'recall',operationId:'hit',target:'one',occurredDay:1,recordedDay:1,millis:110,ordinal:1};

test('仅查当前判断不触发历史展开；跨日迟到、回想与授权和完整重算相同',()=>{
  const model=incremental(scope,[base]),rows=[];
  for(const r of [hit,check,base]){
    rows.push(r);model.append(r);
    for(const cutoff of [[1,90],[1,100],[1,120],[2],[3]]){
      const {decision,group}=strictView(rows,scope,[base]).asOf(...cutoff);
      assert.deepEqual(model.current(...cutoff),{decision,group});
    }
  }
  assert.deepEqual(model.stats(),{reused:0,rebuilt:0});
  assert.equal(model.asOf(3).revisions.length,2);
  assert.deepEqual(model.stats(),{reused:0,rebuilt:2});
});
test('仅查当前判断不能污染后续查询',()=>{
  const model=incremental(scope,[base]);model.append(base);
  const before=model.current(1);before.group.length=0;before.decision.history[0].text='改写副本';
  assert.equal(model.current(1).group.length,1);
  assert.deepEqual(model.current(1).decision.history,[base]);
});
test('同根复述不增加共根事件，共用独立材料时准确列出事件',()=>{
  const many=[base,{...base,operationId:'dup',derivedFrom:'one'},
    {...base,operationId:'other',eventId:'else',claimId:'other'},
    {...base,operationId:'another',eventId:'third',claimId:'another',rootId:'separate'}];
  const out=replay(many,{...scope,asOf:1});
  assert.deepEqual(out.sharedRoots,[['r','else','meet']]);
  assert.equal(out.eventCount,3);assert.equal(out.rootCount,2);
});
