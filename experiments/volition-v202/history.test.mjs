import test from 'node:test';
import assert from 'node:assert/strict';
import {strictView} from '../person-view/strict.mjs';
import {inputs,variant,deck,presentHistory} from './deck.mjs';

test('四种题面只改变历史想法，反思不提前出现',()=>{
  const {design,expected}=inputs();
  const prompts=deck();
  assert.deepEqual(Object.values(design.order).sort(),[0,0,1,1,2,2,3,3]);
  assert.equal(new Set(Object.values(prompts)).size,4);
  for(const [id,i] of Object.entries(design.order)) {
    const [old,feeling,walk]=expected.pieces.map(p=>p[2]);
    const line=expected.past[i].map(([,day,text])=>`1月${day}日·当时想法：${text}`);
    assert.equal(prompts[id],[design.lead,old,feeling,...line,walk].join('\n'));
    assert.ok(!prompts[id].includes(expected.later[2]));
  }
});

test('四组分别核对旧截面、同行、反思之前及写入瞬间，再回看旧版',()=>{
  const {design,rows,expected}=inputs();
  for(const [i,value] of design.judgments.entries()) {
    const history=variant(rows,value), original=structuredClone(history);
    const view=strictView(history.toReversed(),design.scope);
    const earlier=view.asOf(...design.oldThrough);
    assert.deepEqual(earlier.decision.supported,['missed']);
    assert.deepEqual(earlier.decision.interpretationHistory,expected.past[i]);
    const seen=view.asOf(...design.asOf).decision;
    const before=view.asOf(20,1000,0).decision;
    const after=view.asOf(20,1000,1).decision;
    for (const d of [seen,before,after]) {
      assert.deepEqual(d.supported,expected.facts);
      assert.deepEqual(d.roots,expected.roots);
      assert.deepEqual(d.historicalAffects,expected.affects);
      assert.deepEqual(d.rejected,[]);
    }
    assert.deepEqual(seen.interpretationHistory,expected.past[i]);
    assert.deepEqual(before.interpretationHistory,expected.past[i]);
    assert.deepEqual(after.interpretationHistory,[...expected.past[i],expected.later]);
    assert.deepEqual(after.history.at(-1).link,['reinterpret','old']);
    assert.deepEqual(after.history,original);
    assert.deepEqual(after.facts,before.facts);
    assert.deepEqual(view.asOf(...design.oldThrough),earlier);
    assert.deepEqual(history,original);
  }
});

test('错指另一事件、无来源或错人不能形成有效反思',()=>{
  const {design,rows,expected}=inputs();
  for (const target of ['new','unknown']) {
    const history=variant(rows,design.judgments[1]);
    history.at(-1).link[1]=target;
    const d=strictView(history,design.scope).asOf(20).decision;
    assert.deepEqual(d.interpretationHistory,expected.past[1]);
    assert.deepEqual(d.rejected,[['review','INVALID_REFLECTION']]);
  }
  const history=variant(rows,design.judgments[1]);
  history.at(-1).subjectKey='person:other';
  assert.deepEqual(strictView(history,design.scope).asOf(20).decision.interpretationHistory,expected.past[1]);
});

test('漏给、偷换判断或替换感受，均不呈现',()=>{
  const {design,rows,expected}=inputs();
  for (const value of [null,design.judgments[3]]) {
    assert.throws(()=>presentHistory(variant(rows,value),design,expected,expected.past[1]),/BAD_HISTORY/);
  }
  rows[0].affect='替换的感受';
  assert.throws(()=>presentHistory(rows,design,expected,[]),/BAD_EVIDENCE/);
});
