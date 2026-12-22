import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkpointed} from './checkpoint.mjs';
import {strictView} from './strict.mjs';
import {make} from './scale.mjs';
const scope={subjectKey:'person:synthetic',topic:'reliability.appointment'};
test('同根跨事件、跨事件纠正、反思和回想须显式拒绝，不能静默漏算',()=>{
  const h=checkpointed(scope);h.append(make(0));
  for(const row of [{...make(10),rootId:'r0'},{...make(18),link:['correction','op0']}]){
    assert.throws(()=>h.append(row),/CROSS_EVENT_DEPENDENCY/);
  }
  for(const row of [{...make(1),action:'recall'},{...make(1),assertionKind:'interpretation'}]){
    assert.throws(()=>h.append(row),/UNSUPPORTED_RECORD/);
  }
  assert.equal(h.stats().size,1);
});
test('迟到插入恰在检查点边界时只失效后缀；流式结果不能污染后续状态',()=>{
  const rows=Array.from({length:30},(_,i)=>make(i)),h=checkpointed(scope,{interval:8});
  rows.forEach((r,i)=>{if(i!==8)h.append(r)});h.build();h.append(rows[8]);
  assert.equal(h.stats().indexed,8);
  const expected=strictView(rows,scope).asOf(31).revisions;
  const iter=h.iterate(8,15);const first=iter.next().value;
  assert.throws(()=>first.to.accepted[0].rootIds.push('invalid'),TypeError);
  first.correction[0].record.text='changed';
  assert.deepEqual([...iter],expected.slice(9,15));
  assert.deepEqual([...h.iterate()],expected);
  assert.equal(h.stats().rebuilt,29+22);
});
test('正在迭代的历史若被追加则拒绝混合两个版本',()=>{
  const h=checkpointed(scope);h.append(make(0));h.append(make(1));
  const iter=h.iterate();iter.next();h.append(make(2));
  assert.throws(()=>iter.next(),/HISTORY_CHANGED/);
});
