import test from 'node:test';
import assert from 'node:assert/strict';
import f from './scenario.json' with {type:'json'};
import {trials} from './deck.mjs';

const options={run:'fixed-replay',supplement:true};
const lookup=(scenario,name)=>trials(scenario,options).find(t=>t.factor===name);

test('E01 同一复跑批次中，旧版引用不能贴到改文后的新卡上',()=>{
  const old=lookup(f,'基线').form,modified=structuredClone(f);
  modified.history[4][6]='我想留点时间给自己。';
  const revised=lookup(modified,'基线');
  assert.notEqual(old.digest,revised.form.digest);
  const response={...f.examples[0],basis:[old.records[4].operationId],counter:[old.records[8].operationId]};
  assert.throws(()=>revised.collect({trialId:revised.form.trialId,digest:revised.form.digest,response}),/WRONG_REFERENCE/);
});

test('E02 14 张展示卡可复现；示范回答、配对标签及截止后的记录不影响卡片',()=>{
  const forms=s=>trials(s,options).map(x=>x.form);
  const original=forms(f),other=structuredClone(f);
  assert.equal(original.length,14);
  other.examples=[];other.history[9][6]='合成未来标记';other.pairs[0][0]='合成标签';
  assert.deepEqual(forms(other),original);
  assert.equal(new Set(original.flatMap(x=>x.records.map(r=>r.operationId))).size,126);
  for(const form of original)assert.deepEqual(Object.keys(form).sort(),['asOf','digest','question','records','scope','trialId']);
});
