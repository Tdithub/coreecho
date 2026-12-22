import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {serialize,deserialize} from 'node:v8';
import {strictView} from './strict.mjs';
import {mixed,reopen} from './mixed.mjs';

const scope={subjectKey:'person:prefix',topic:'reliability.appointment'};
const fact={...scope,operationId:'a',claimId:'miss',eventId:'meet',rootId:'ra',occurredDay:1,recordedDay:1,
  millis:20,ordinal:1,assertionKind:'verified',claimStatus:'supported',sourceType:'verification',
  speakerKey:'self',text:'虚构失约',direction:-1,visibility:'private'};
const thought={...fact,operationId:'t',ordinal:3,claimId:null,rootId:null,assertionKind:'interpretation',
  direction:0,text:'我也许误会了',link:['reinterpret','a']};
const report={...fact,operationId:'s',ordinal:4,claimId:'said',eventId:'speech',direction:0,assertionKind:'report',
  allegation:{eventId:'meet',claimId:'miss',occurredDay:1,claimStatus:'pending'}};
const hash=b=>createHash('sha256').update(b).digest('hex');

test('撤销名单中的数组空位使整次操作无效',()=>{
  const fix={...fact,operationId:'fix',ordinal:2,rootId:'rc',claimId:'moved',text:'模拟改期',direction:0,
    reason:'模拟回执',link:['correction','a'],supersedesClaimIds:['miss',,]};
  const d=strictView([fact,fix],scope).asOf(1).decision;
  assert.deepEqual(d.supported,['miss']);assert.deepEqual(d.inactiveSourceIds,[]);
  assert.equal(d.correctionAudit[0].status,'UNKNOWN_TARGET');
});

test('有效反思不被后来转述抹掉，反思前已失效的来源仍不得引用',()=>{
  for(const ordinal of [2,4]){
    const batch=[fact,thought,{...report,ordinal}];
    const actual=strictView(batch,scope).asOf(1);
    assert.deepEqual(actual.decision.interpretationHistory,ordinal===4?[['t',1,'我也许误会了']]:[]);
    assert.deepEqual(actual.decision.supported,[]);
    assert.deepEqual(mixed(batch,scope).asOf(1),actual);
  }
});

test('显式空值的伪纠正不能挤占两份合法转述的历史位置',()=>{
  const bad={...report,ordinal:1,operationId:'bad',supersedesClaimIds:undefined};
  const middle={...report,operationId:'mid',ordinal:2,rootId:'rm',eventId:'other',
    allegation:{...report.allegation,eventId:'other-target',claimId:'middle'}};
  const batch=[bad,middle,report];
  const expected=strictView(batch,scope).asOf(1);
  assert.deepEqual(expected.revisions.at(-1).to.pending.map(x=>x.claimId),['middle','miss']);
  assert.deepEqual(mixed(batch,scope).asOf(1),expected);
});

test('未知规则缓存明确拒绝；未标规则的缓存只按原文重建',()=>{
  const rows=[fact,thought,report];
  const data=deserialize(mixed(rows,scope).encode());
  const wrong=serialize({...data,rules:'future'});
  assert.throws(()=>reopen(wrong,hash(wrong),scope),/CACHE_RULES/);
  delete data.rules;data.changes=[];data.points=[];
  const old=serialize(data);
  assert.deepEqual(reopen(old,hash(old),scope).asOf(1),strictView(rows,scope).asOf(1));
});
