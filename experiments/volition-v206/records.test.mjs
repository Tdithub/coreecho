import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deck} from './deck.mjs';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const sha=text=>createHash('sha256').update(text).digest('hex');
const {ids}=JSON.parse(read('expected.json'));
const rows=JSON.parse(read('answers.json'));
const notes=JSON.parse(read('reading.json'));

test('重建采样前十题，逐字节匹配冻结材料',()=>{
  const raw=read('prompts.json');
  assert.equal(sha(raw),'933c66244ee653dde9e31a32e7404eba01282ca45e85de6fa6a751046e463669');
  assert.equal(JSON.stringify(deck(),null,2)+'\n',raw);
});

function verify(records,groups) {
  assert.deepEqual(records.map(r=>r.id),Object.keys(deck()));
  assert.equal(new Set(records.flatMap(r=>[r.dispatch,r.notice])).size,20);
  for(const row of records) assert.ok(row.notice>row.dispatch && row.answer.trim());
  assert.equal(groups.length,5);
  groups.forEach(({quotes},index)=>{
    assert.deepEqual(Object.keys(quotes),ids[index]);
    for (const [id,parts] of Object.entries(quotes)) {
      assert.ok(parts.length>=2);
      const {answer}=records.find(r=>r.id===id);
      for (const q of parts) assert.ok(q.trim() && answer.includes(q),id);
    }
  });
}
test('两批各覆盖五种背景，逐场核对派发、通知与引文',()=>{
  verify(rows,notes);
  for(const [i,batch] of [rows.slice(0,5),rows.slice(5)].entries()) {
    assert.deepEqual(batch.map(r=>r.id).sort(),ids.map(pair=>pair[i]).sort());
  }
  assert.ok(Math.max(...rows.slice(0,5).map(r=>r.notice))<rows[5].dispatch);
});
test('保留采样后的原答、读者概述和配对记录，不用它们生成题目',()=>{
  assert.equal(sha(read('answers.json')),'77c57a23e0c7cd7c40fee791cf633f1b27a72b6a00c957b95722cfd8e3fafc37');
  assert.equal(sha(read('reader.md')),'fcde321e1a26d2f0456f17393335d802fc87a8e49c4ab5b349a04c9a80b683c4');
  assert.equal(sha(read('reading.json')),'1cbd18ba879612c1ea043dfb41ac9bc768bf2760a5ae840a16cb1f925504c2dd');
  const seen=[...read('reader.md').matchAll(/^(\w+)：.+$/gm)].map(m=>m[1]);
  assert.notDeepEqual(seen,rows.map(r=>r.id));
  assert.deepEqual(seen.sort(),ids.flat().sort());
});
test('缺答、重复通知、同题交换、将问时间误写为问原因均能检出',()=>{
  const reject=(r,g)=>assert.throws(()=>verify(r,g),assert.AssertionError);
  reject(rows.slice(1),notes);
  const dup=structuredClone(rows);dup[0].notice=dup[1].notice;reject(dup,notes);
  const swap=structuredClone(rows);
  [swap[0].answer,swap[7].answer]=[swap[7].answer,swap[0].answer];
  reject(swap,notes);
  const wrong=structuredClone(notes);wrong[2].quotes.C8[1]='问问她之前那几次为什么没走成';
  reject(rows,wrong);
});
