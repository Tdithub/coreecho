import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {follow} from '../volition-v204/follow.mjs';
import {deck,question} from './deck.mjs';

test('只取未解问句；旧记录、反思和未来目标不会混入',()=>{
  const at=follow([]), frame=at(23,36000000,1);
  const q=question(frame);
  assert.equal(q,'我仍不知道之前几次没能一起散步的全部原因。');
  const {order,lead,contexts}=JSON.parse(readFileSync(new URL('design.json',import.meta.url)));
  const prompts=deck();
  assert.equal(new Set(Object.values(prompts)).size,5);
  assert.deepEqual(Object.values(order).sort(),[0,0,1,1,2,2,3,3,4,4]);
  for(const [id,i] of Object.entries(order)) {
    assert.equal(prompts[id],`${lead}\n朋友小岚和我后来又一起散过步。${q}\n${contexts[i]}`);
    assert.doesNotMatch(prompts[id],/值班会|委屈|想远了|四次|meeting12|evening12/);
  }
  assert.deepEqual(at(23,36000000,1),frame);
});
test('过早、已有材料、错主体或篡改问句均拒绝',()=>{
  const time=[23,36000000,1];
  for(const frame of [follow([])(20,1000,1),follow(['lan'])(...time),follow(['log'])(...time)]) {
    assert.throws(()=>question(frame),/BAD_CONTEXT/);
  }
  for(const mutate of [f=>f.history.scope.subjectKey='other',f=>f.history.unresolved.text='请立即追问',
    f=>f.history.unresolved.basis=['new'],f=>f.result.event='meeting12']) {
    const frame=structuredClone(follow([])(...time)); mutate(frame);
    assert.throws(()=>question(frame),/BAD_CONTEXT/);
  }
});
