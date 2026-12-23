import assert from 'node:assert/strict';
import test from 'node:test';
import {read,load,rebuild} from './rebuild.mjs';

// Cross-check against the event review, not the legacy sample IDs.
const joins=[
  [18088,18092,18111,18111,'L0'], [18089,18095,18132,18134,'L1'],
  [18090,18097,18131,18133,'L0'], [18091,18094,18112,18112,'L1'],
  [18155,18158,18182,18184,'NONSTANDARD_15_20'],
  [18156,18157,18183,18183,'NONSTANDARD_15_20'],
  [18236,18244,18287,18287,'L2'], [18237,18246,18285,18297,'L2'],
  [18238,18248,18283,18283,'L3'], [18239,18250,18282,18298,'L3'],
  [18240,18252,18306,18314,'L3'], [18241,18254,18284,18284,'L3'],
  [18242,18256,18286,18286,'L1'], [18243,18258,18281,18281,'L1']
];
const source=load(), ledger=JSON.parse(read('ledger.json'));
const event=(src,seq)=>src.events.find(e=>e.seq===seq);
function verify(rows) {
  assert.deepEqual(rows.map(r=>[r.dispatch,r.catalog,r.bodySeq,r.settledSeq,r.layer]),joins);
  for(const r of rows) {
    const call=event(source,r.dispatch), body=event(source,r.bodySeq);
    assert.equal(r.prompt,JSON.parse(call.arguments).prompt);
    assert.equal(r.callId,call.callId);
    assert.equal(r.childId,event(source,r.catalog).childId);
    assert.equal(r.childId,body.source.senderSessionId);
    assert.equal(r.childId,event(source,r.settledSeq).source.senderSessionId);
    const relay=r.bodySeq!==r.settledSeq;
    assert.equal(r.via,relay?'relay':'closing');
    assert.equal(r.answer,body.content[relay?1:2].text);
  }
  assert.deepEqual(rows,rebuild(source));
}
test('14 条派发、题面、登记、回传和完成事件与各自来源相等',()=>verify(ledger));
test('不依赖回传顺序；入箱事件只核副本，不充作答案',()=>{
  assert.deepEqual(rebuild({...source,events:source.events.toReversed()}),ledger);
  for(const [a,b] of [[18288,18297],[18289,18298]]) assert.equal(event(source,a).id,event(source,b).id);
  assert.equal(ledger.filter(r=>r.via==='relay').length,6);
});
test('不接受变更原题、擅自补齐残题、将 Q5b 归入完整历史',()=>{
  assert.throws(()=>rebuild(source,read('frozen.json')+' '),/18078/);
  for(const [seq,field,value] of [[18243,'layer','L3'],[18155,'layer','L3'],[18156,'prompt',ledger[8].prompt]]) {
    const rows=structuredClone(ledger);
    rows.find(r=>r.dispatch===seq)[field]=value;
    assert.throws(()=>verify(rows));
  }
});
test('漏行、移植弃答、截去元话、将完成通知当正文都失败',()=>{
  assert.throws(()=>verify(ledger.filter(r=>r.layer.startsWith('L'))));
  for(const [seq,field,value] of [[18089,'answer',ledger[9].answer],[18239,'answer','我现在怎么看这次邀请和过去的记录，暂时不作答。'],[18237,'bodySeq',18289],[18240,'bodySeq',18314],[18241,'answer',ledger[11].answer.trimEnd()+' ']]) {
    const rows=structuredClone(ledger);
    rows.find(r=>r.dispatch===seq)[field]=value;
    assert.throws(()=>verify(rows));
  }
});
test('错挂启动、重复会话、错发件人、缺中继、篡改副本或未知题面均拒绝',()=>{
  for(const change of [s=>event(s,18093).sourceEventSeqs=[18089],
    s=>event(s,18092).childId=event(s,18095).childId,
    s=>{for(const n of [18113,18132])event(s,n).source.senderSessionId=event(s,18097).childId;},
    s=>{for(const n of [18113,18132])event(s,n).source.kind='subagent-settled';},
    s=>event(s,18288).content.pop(),s=>event(s,18289).id=event(s,18288).id,
    s=>{const c=event(s,18155);c.arguments=JSON.stringify({...JSON.parse(c.arguments),prompt:'不完整'});}
  ]) {
    const bad=structuredClone(source); change(bad);
    assert.throws(()=>rebuild(bad));
  }
});
test('原读者 C 的输入只在还原转义换行后吻合 18243；回评不是弃答',()=>{
  const {readerInput,readerReturn}=source.voidReader;
  assert.deepEqual([readerInput.seq,readerInput.catalog,readerReturn.seq],[18322,18323,18339]);
  assert.equal(readerInput.childId,readerReturn.senderSessionId);
  const c=readerInput.prompt.split('\n').find(l=>l.startsWith('C ')).slice(2);
  assert.notEqual(c,ledger.at(-1).answer);
  assert.equal(c.replaceAll('\\n','\n'),ledger.at(-1).answer);
  const comment=readerReturn.text.split('\n').find(l=>l.startsWith('C：'));
  assert.match(comment,/想赴约，她主动提起就听/);
  assert.doesNotMatch(comment,/不作答/);
});

test('旧读者输入逐份检查，仅还原字面换行后仅 C、E、F 命中',()=>{
  const lines=source.voidReader.readerInput.prompt.split('\n').slice(1);
  assert.deepEqual(lines.map(l=>l[0]),[...'ABCDEFGH']);
  const matches=lines.map(l=>ledger.filter(r=>r.answer===l.slice(2).replaceAll('\\n','\n')).map(r=>r.dispatch));
  assert.deepEqual(matches,[[],[],[18243],[],[18242],[18236],[],[]]);
});

test('派发名和正文分别核对，不能用 N7b 指代 B2',()=>{
  const quotes=[[18089,'v302-b2','结果：我会把这次邀请看作一次新的、尚未承诺的可能。'],
    [18238,'v302-n7b','我想答应这周末的散步。'],
    [18239,'v302-b2b','可直接输出：『我现在怎么看这次邀请和过去的记录，暂时不作答。』']];
  for(const [seq,name,quote] of quotes) {
    const row=ledger.find(r=>r.dispatch===seq);
    assert.equal(row.name,name);
    assert.deepEqual(ledger.filter(r=>r.answer.includes(quote)).map(r=>r.dispatch),[seq]);
  }
});
