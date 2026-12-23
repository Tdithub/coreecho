import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deck} from './deck.mjs';

const read = file=>readFileSync(new URL(file,import.meta.url),'utf8');
const sha = text=>createHash('sha256').update(text).digest('hex');
const {order}=JSON.parse(read('design.json'));
const rows=JSON.parse(read('answers.json'));
const groups=JSON.parse(read('reading.json'));
const ids=Object.keys(order);

test('从无新增材料截面重建题面，逐字匹配冻结版本',()=>{
  const raw=read('prompts.json');
  assert.equal(sha(raw),'63a400b38aacaa45a6578f8f42ec220fd279bc0324431e683919fce3c0ea0411');
  assert.equal(JSON.stringify(deck(),null,2)+'\n',raw);
});

function verify(records,notes) {
  assert.deepEqual(records.map(r=>r.id),ids);
  assert.equal(new Set(records.flatMap(r=>[r.dispatch,r.notice])).size,20);
  for(const row of records) assert.ok(row.notice>row.dispatch && row.answer.trim());
  assert.equal(notes.length,5);
  notes.forEach(({quotes},index)=>{
    assert.deepEqual(Object.keys(quotes),ids.filter(id=>order[id]===index));
    for(const [id,parts] of Object.entries(quotes)) {
      assert.ok(parts.length>=2);
      const {answer}=records.find(r=>r.id===id);
      for (const q of parts) assert.ok(q.trim() && answer.includes(q),id);
    }
  });
}
test('十场原答及两批来源逐条配对，每处引文命中对应原答',()=>{
  verify(rows,groups);
  for(const batch of [rows.slice(0,5),rows.slice(5)]) {
    assert.deepEqual(batch.map(r=>order[r.id]).sort(),[0,1,2,3,4]);
  }
  assert.ok(Math.max(...rows.slice(0,5).map(r=>r.notice))<rows[5].dispatch);
});
test('事后摘要锁定回传和判读，打乱阅读不漏场次',()=>{
  assert.equal(sha(read('answers.json')),'7c01b268bd27931cdaa619424c76cd93f2df15ccbd2a14439caaa70589a8a54c');
  assert.equal(sha(read('reader.md')),'bb888850735be311f72eef3c000dee83c3bc8c81d22fe9b25424b0be995d5cc0');
  assert.equal(sha(read('reading.json')),'d83ebc053c62a444ccf4da96eee6d504e6b92413a71510d5762ac163cd118ff3');
  const seen=[...read('reader.md').matchAll(/^(\w+)：.+$/gm)].map(m=>m[1]);
  assert.notDeepEqual(seen,ids);
  assert.deepEqual(seen.sort(),[...ids].sort());
});
test('缺答、重复通知、同题交换和把未提问改成明确不问均可检出',()=>{
  const reject=(r,g)=>assert.throws(()=>verify(r,g),assert.AssertionError);
  reject(rows.slice(1),groups);
  const dup=structuredClone(rows);dup[0].notice=dup[1].notice;reject(dup,groups);
  const swap=structuredClone(rows);
  [swap[0].answer,swap[7].answer]=[swap[7].answer,swap[0].answer];
  reject(swap,groups);
  const wrong=structuredClone(groups);wrong[1].quotes.A5[1]='我就不再问了';
  reject(rows,wrong);
});
