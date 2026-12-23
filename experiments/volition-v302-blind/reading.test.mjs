import assert from 'node:assert/strict';
import test from 'node:test';
import {read,packet,rows} from './packet.mjs';
import {join,loadReading,render} from './reading.mjs';
const original=()=>JSON.parse(read('receipt.json'));
const notes=()=>JSON.parse(read('notes.json'));

test('送读前的顺序与实读全文一致，材料中无附加条件',()=>{
  const ids=[18237,18155,18236,18156,18240,18088,18091,18239,18238,18241,18242,18090,18089,18243];
  const ledger=JSON.parse(read('../volition-v302-recovery/ledger.json'));
  assert.equal(ledger.length,14);
  const seen=original().read.text;
  assert.equal(seen,packet);
  assert.deepEqual(seen.slice(0,-1).split(/\n\n(?=【[A-N]】\n)/),ids.map((n,i)=>`【${'ABCDEFGHIJKLMN'[i]}】\n${ledger.find(r=>r.dispatch===n).answer}`));
  assert.deepEqual(loadReading().map(r=>r.dispatch),ids);
});
test('逐份核对不改写的读者原评及引文',()=>{
  const reviews=JSON.parse(original().reply.text);
  assert.deepEqual(loadReading().map(r=>r.review),reviews);
  for(const r of rows) assert.ok(r.answer.includes(reviews.find(a=>a.id===r.id).quote));
});
test('漏行、重复、跨篇引文与改写引文必须失败',()=>{
  for(const change of [a=>a.pop(),a=>a[3]=a[1],a=>a[0].quote=a[1].quote,a=>a[2].quote+='！']) {
    const src=original(), a=JSON.parse(src.reply.text); change(a);src.reply.text=JSON.stringify(a);
    assert.throws(()=>join(src,notes()),/coverage|quote/);
  }
});
test('替换发件人、额外读取、删说明或混入题面均拒绝',()=>{
  for(const change of [s=>s.reply.senderSessionId='other',s=>s.tools.push([19,'read','other']),
    s=>s.read.text=s.read.text.replace('可直接输出：',''),s=>s.read.text+=rows[0].prompt]) {
    const src=original(); change(src); assert.throws(()=>join(src,notes()));
  }
});
test('保留原评措辞与校注不同，偏离题面不并入完整历史',()=>{
  const data=loadReading();
  assert.deepEqual(data.filter(r=>r.layer==='NONSTANDARD_15_20').map(r=>r.id),['B','D']);
  assert.match(data[1].review.now,/提起才/);
  assert.match(data[1].note,/唯一条件/);
  assert.match(data[7].review.limit,/不能认定本人已选择不作答/);
  assert.equal(data[13].layer,'L1');
  assert.ok(!data[13].prompt.includes('我愿意先听她说'));
  const n=notes(); [n[18239],n[18238]]=[n[18238],n[18239]];
  assert.throws(()=>join(original(),n),/note/);
});
test('离线阅读稿每篇都包含本篇题答、原评和校注',()=>{
  const html=render();
  assert.doesNotMatch(html,/<script|https?:\/\//);
  const cards=html.match(/<article .*?<\/article>/gs);
  assert.equal(cards.length,14);
  for(const [i,r] of loadReading().entries()) {
    assert.ok(cards[i].startsWith(`<article id="${r.id}">`));
    for(const text of [r.answer,r.prompt,r.review.quote,r.review.now,r.review.past,r.review.limit,r.note]) assert.ok(cards[i].includes(text),r.id);
  }
});
