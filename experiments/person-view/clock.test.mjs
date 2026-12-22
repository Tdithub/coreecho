import {test} from 'node:test';
import assert from 'node:assert/strict';
import {incremental} from './incremental.mjs';
import {strictView} from './strict.mjs';

const scope={subjectKey:'person:A',topic:'reliability.appointment'};
test('保留的未知身份、未分类议题及空白键不得生成空白认知档案',()=>{
  for(const patch of [{topic:'legacy:unclassified'},{subjectKey:'legacy:unassigned'},{topic:' '},{subjectKey:''}]){
    const invalid={...scope,...patch};
    assert.throws(()=>strictView([],invalid).asOf(1),/UNKNOWN_SCOPE/);
    assert.throws(()=>incremental(invalid).asOf(1),/UNKNOWN_SCOPE/);
  }
});
const source={...scope,operationId:'record',eventId:'meeting',claimId:'miss',rootId:'r',
  speakerKey:'self',occurredDay:1,recordedDay:1,millis:200,ordinal:2,assertionKind:'verified',
  claimStatus:'supported',sourceType:'verification',visibility:'public',direction:-1,text:'虚构约定记录'};
const read=(id,millis,ordinal)=>({...scope,operationId:id,action:'recall',target:'record',
  occurredDay:1,recordedDay:1,millis,ordinal,visibility:'private'});

test('明确预期：过去的两次未命中不能被随后入库的记录改成命中',()=>{
  const rows=[read('later',200,3),source,read('early',100,1),read('at-same-ms',200,1)];
  const inc=incremental(scope,[source]);
  for(const row of rows)inc.append(row);
  for(const model of [strictView(rows,scope,[source]),inc]){
    for(const [ms,ord,attempts,hits,visible] of [[100,1,1,0,0],[200,1,2,0,0],[200,2,2,0,1],[200,3,3,1,1]]){
      const v=model.asOf(1,ms,ord);
      assert.deepEqual([v.decision.attempts,v.decision.hits,v.group.length],[attempts,hits,visible]);
      assert.equal(v.decision.strength.record??0,hits);
    }
  }
});

test('前缀长度相同但内容变化时不得沿用缓存；晚到记录不能影响更早回想',()=>{
  const inc=incremental(scope,[source]);
  inc.append(source);inc.append(read('later',210,1));
  assert.equal(inc.asOf(1,210).decision.hits,1);
  inc.append(read('early',100,1));
  const prior=inc.asOf(1,200);
  assert.deepEqual([prior.decision.attempts,prior.decision.hits],[1,0]);
  assert.equal(inc.asOf(1,210).decision.hits,1);
  assert.equal(inc.asOf(1,100).group.length,0);
});

test('多次迟到插入、冲突与澄清：每个截止点与冷重算逐字段对照',()=>{
  const conflict={...source,operationId:'dispute',rootId:'other',millis:300,direction:1,
    text:'模拟相反证据',visibility:'private'};
  const fix={...source,operationId:'clarify',rootId:'final',claimId:'rescheduled',direction:0,
    recordedDay:2,millis:4,reason:'模拟确认改期',text:'已改期',visibility:'private',
    supersedesClaimIds:['miss'],link:['correction','record']};
  const inputs=[fix,read('look',301,2),conflict,source,read('first',120,1)];
  const inc=incremental(scope,[source]),known=[];
  for(const row of inputs){
    inc.append(row);known.push(row);
    const cold=strictView(known,scope,[source]);
    for(const cutoff of [[2],[1,199],[1,201],[1,300],[2,3],[2,4]]){
      assert.deepEqual(inc.asOf(...cutoff),cold.asOf(...cutoff));
    }
  }
  assert.equal(inc.asOf(1,300).decision.unresolvedConflicts,1);
  assert.deepEqual(inc.asOf(2).decision.supported,['rescheduled']);
  assert.equal(inc.asOf(2).decision.unresolvedConflicts,0);
});

test('授权重复或不符时公开结果为空，不因缓存复用而放宽',()=>{
  for(const proofs of [[source,source],[{...source,text:'未经确认的版本'}]]){
    const inc=incremental(scope,proofs);inc.append(source);
    assert.deepEqual(inc.asOf(1).group,[]);assert.deepEqual(inc.asOf(2).group,[]);
    assert.equal(inc.asOf(2).decision.facts.length,1);
  }
});

test('固定种子：24 组交错追加、回看和重新查询，逐字段比较 720 次',()=>{
  const fact={...source,millis:50,ordinal:1};
  const rows=[read('early',10,2),read('later',60,2),fact,
    {...fact,operationId:'check',millis:80,rootId:'new',claimId:'checked',direction:0,visibility:'private',
      reason:'核验',link:['correction','record'],supersedesClaimIds:['miss']},
    {...fact,operationId:'clash',rootId:'other',direction:1,millis:70,visibility:'private'},read('last',90,2)];
  let seed=420,checks=0;
  const next=n=>{seed=(seed*1664525+1013904223)>>>0;return seed%n;};
  for(let i=0;i<24;i++){
    const queue=[...rows],history=[],model=incremental(scope,[fact]);
    while(queue.length){
      const [row]=queue.splice(next(queue.length),1);
      model.append(row);history.push(row);
      const cold=strictView(history,scope,[fact]);
      for(const t of [100,0,next(100),row.millis,100]){
        assert.deepEqual(model.asOf(1,t),cold.asOf(1,t));checks++;
      }
    }
  }
  assert.equal(checks,720);
});
