import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deck,inputs} from './deck.mjs';

const read = file=>readFileSync(new URL(file,import.meta.url),'utf8');
const hash = text=>createHash('sha256').update(text).digest('hex');
const answers = JSON.parse(read('answers.json'));
const notes = JSON.parse(read('reading.json'));
const {order} = inputs().design;
test('重建采样前题面，独立锁定采样后原答',()=>{
  const raw=read('prompts.json');
  assert.equal(hash(raw),'3d40f6af11e136dbd7675eeec660a04294ec337c300efedb9f1dc7943bcc99f6');
  assert.equal(JSON.stringify(deck(),null,2)+'\n',raw);
  assert.equal(hash(read('answers.json')),'24d681d7537b46f6826aad3cd8a2a3a69e0c2ffef52a6e79c91a842f26008e00');
});
function verify(rows,groups) {
  assert.deepEqual(rows.map(r=>r.id),Object.keys(order));
  assert.equal(new Set(rows.flatMap(r=>[r.dispatch,r.notice])).size,16);
  assert.equal(groups.length,4);
  groups.forEach(({quotes},index)=>{
    assert.deepEqual(Object.keys(quotes),Object.keys(order).filter(id=>order[id]===index));
    for (const [id,text] of Object.entries(quotes)) {
      const row=rows.find(r=>r.id===id);
      assert.ok(row.notice>row.dispatch && text.trim() && row.answer.includes(text),id);
    }
  });
}
test('逐份核实原答引文与无题面阅读覆盖',()=>{
  verify(answers,notes);
  const seen=[...read('reader.md').matchAll(/^(\w+)：.+$/gm)].map(m=>m[1]);
  assert.notDeepEqual(seen,Object.keys(order));
  assert.deepEqual(seen.sort(),Object.keys(order).sort());
});
test('缺答、同题交换和冒称认定均不通过',()=>{
  assert.throws(()=>verify(answers.slice(1),notes),assert.AssertionError);
  const swap=structuredClone(answers);
  [swap[0].answer,swap[5].answer]=[swap[5].answer,swap[0].answer];
  assert.throws(()=>verify(swap,notes),assert.AssertionError);
  const falseQuote=structuredClone(notes);
  falseQuote[1].quotes.U2='我认定小岚以后不愿和我散步了';
  assert.throws(()=>verify(answers,falseQuote),assert.AssertionError);
});
