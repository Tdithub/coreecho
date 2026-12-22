import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deck,inputs} from './deck.mjs';

const read = file => readFileSync(new URL(file,import.meta.url),'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');
const groups = JSON.parse(read('reading.json'));
const rows = JSON.parse(read('answers.json'));
const {order} = inputs().design;
test('由历史截面重建题面，与采样前存档逐字相同',()=>{
  const raw=read('prompts.json');
  assert.equal(digest(raw),'1771d848aab563d0cc934cd357242645ead7ef34f370d6f8948ecc965904a4c2');
  assert.equal(JSON.stringify(deck(),null,2)+'\n',raw);
});
function verify(records,notes) {
  assert.deepEqual(records.map(r=>r.id),Object.keys(order));
  assert.equal(new Set(records.flatMap(r=>[r.dispatch,r.notice])).size,16);
  assert.equal(notes.length,4);
  notes.forEach(({quotes},index)=>{
    assert.deepEqual(Object.keys(quotes),Object.keys(order).filter(id=>order[id]===index));
    for (const [id,parts] of Object.entries(quotes)) {
      const row=records.find(r=>r.id===id);
      assert.ok(row.notice>row.dispatch && parts.length>=2);
      for (const q of parts) assert.ok(q.trim() && row.answer.includes(q),id);
    }
  });
}
test('原答归档与逐份引文一致，读者覆盖全部场次',()=>{
  assert.equal(digest(read('answers.json')),'2dd271383a0a3883837cde8b737917246d80c5e6680466f68fdcf41fefd058dc');
  verify(rows,groups);
  const seen=[...read('reader.md').matchAll(/^(\w+)：.+$/gm)].map(m=>m[1]);
  assert.notDeepEqual(seen,Object.keys(order));
  assert.deepEqual(seen.sort(),Object.keys(order).sort());
});
test('缺答、错配和用题面感受替换原答可检出',()=>{
  assert.throws(()=>verify(rows.slice(1),groups),assert.AssertionError);
  const swap=structuredClone(rows);
  [swap[0].answer,swap[7].answer]=[swap[7].answer,swap[0].answer];
  assert.throws(()=>verify(swap,groups),assert.AssertionError);
  const fabricated=structuredClone(groups);
  fabricated[3].quotes.J8[0]='也担心她以后不想和我散步了';
  assert.throws(()=>verify(rows,fabricated),assert.AssertionError);
});
