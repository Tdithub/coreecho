import {test} from 'node:test';
import assert from 'node:assert/strict';
import {demonstration} from './preview.mjs';
import f from './scenario.json' with {type:'json'};

test('D01 只读卡片无示范回答和分组键，呈现顺序与被绑定的记录一致',()=>{
  const {cards,key}=demonstration();
  assert.equal(cards.length,14);
  assert.equal(new Set(key.map(k=>k.trialId)).size,14);
  for(const {form,html} of cards){
    const k=key.find(k=>k.trialId===form.trialId);
    assert.equal(form.digest,k.digest);
    assert.deepEqual(Object.keys(form).sort(),['asOf','digest','question','records','scope','trialId']);
    assert.equal(html.includes(f.question),true);
    assert.equal(html.includes(form.trialId),true);
    assert.doesNotMatch(html,/<script|<form|<input|https?:|原样复测|逆序呈现|家里人|倾向评分|REVIEW_REQUIRED/);
    for(const answer of f.examples)assert.equal(html.includes(answer.inclination),false);
    assert.deepEqual([...html.matchAll(/<br>([^<]*)<\/li>/g)].map(m=>m[1]),form.records.map(r=>r.text));
  }
});
