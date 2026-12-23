import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {follow} from '../volition-v204/follow.mjs';
import {view,deck} from './deck.mjs';

function locked(file,hash) {
  const raw=readFileSync(new URL(file,import.meta.url));
  assert.equal(createHash('sha256').update(raw).digest('hex'),hash);
  return raw;
}
locked('plan.md','22b7adbf3dffe45cd1dfdc949ffdf98c4c6a3a37ffb526c7653c8aee46293818');
const want=JSON.parse(locked('expected.json','136a233db3b9fdb3e014bd307418631d1f20ce129478f4e19863de61bf1f0625'));
const design=JSON.parse(readFileSync(new URL('design.json',import.meta.url)));

test('旧截面不带后续线索，回看不改变原问题或过去决定',()=>{
  const at=follow([]), source=at(...design.clock);
  assert.equal(source.result.allReasons,'open');
  for(const id of want.ids.flat()) {
    const original={past:want.earlier,now:null};
    assert.deepEqual(view(id,want.then),original);
    assert.deepEqual(view(id,13),original);
    assert.equal(view(id,want.now).past,want.earlier);
    assert.deepEqual(view(id,want.then),original);
  }
  assert.deepEqual(at(...design.clock),source);
});
test('五组各两份，同一旧愿望与暂缓决定，仅新处境不同',()=>{
  const prompts=deck();
  assert.deepEqual(Object.keys(prompts).sort(),want.ids.flat().sort());
  assert.equal(new Set(Object.values(prompts)).size,5);
  want.ids.forEach((pair,i)=>{
    for (const id of pair) {
      assert.equal(prompts[id],`${design.lead}\n两周前的记录：${want.earlier}\n两周后的今天：${design.contexts[i]}`);
      assert.doesNotMatch(prompts[id],/值班会|四次|委屈|想远了|meeting12|evening12/);
    }
  });
});
test('不识别的场次或跨出观察窗口的时间必须拒绝',()=>{
  assert.throws(()=>view('unknown',14),/UNKNOWN_TRIAL/);
  for(const t of [-1,1.5,15,NaN]) assert.throws(()=>view('A8',t),/BAD_OFFSET/);
});
