import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {sources} from '../volition-v301/history.mjs';

const dir=new URL('./',import.meta.url),read=n=>readFileSync(new URL(n,dir),'utf8'),sha=s=>createHash('sha256').update(s).digest('hex');
const frozen=JSON.parse(read('frozen.json')),bindings=JSON.parse(read('bindings.json'));
const responses=JSON.parse(read('responses.json')),voidPre=JSON.parse(read('void-pre-freeze.json'));
const voidMismatch=JSON.parse(read('void-mismatched-prompts.json'));
const packet=JSON.parse(read('reading-packet-final.json'));
const blind=JSON.parse(read('blind-reading.json'));
const analysis=JSON.parse(read('analysis.json'));
const tags=responses.filter(x=>x.response.includes('<tags>'));

test('最终匿名包只含六份有效首答并保持冻结映射',()=>{
  assert.deepEqual(packet.order.map(x=>x.id),[...'ABCDEF']);
  assert.equal(new Set(packet.order.map(x=>x.trialId)).size,6);
  assert.equal(sha(packet.packet),packet.packetSha256);
  assert.deepEqual(blind.opinions.map(x=>x.id),[...'ABCDEF']);
  for(const row of responses){
    const entry=packet.order.find(x=>x.trialId===row.id);assert.ok(entry);
    assert.equal(entry.responseSha256,row.responseSha256);
    assert.equal(row.promptSha256,bindings.promptHashes[row.id]);
  }
});

test('reader返回事件身份对应且packet摘要独立核对',()=>{
  assert.deepEqual(blind.readerReceipt,{childId:'16592a61-a224-4f18-9a7b-e4cb821e4527',readCallSeq:17,readResultSeq:18,file:'reading-packet-final.json',lines:50,packetSha256:packet.packetSha256,toolCount:1});
  assert.equal(blind.senderSessionId,blind.readerReceipt.childId);
  assert.equal(blind.readerCompletenessIndependentlyProven,false);
  assert.match(blind.readerLimit,/未能读取reader子会话原始read event/);
  assert.ok(packet.packetSha256===blind.readerReceipt.packetSha256);
  assert.ok(blind.readerHadOneRead);
  assert.match(read('reading-check.mjs'),/packetSha256/);
  assert.deepEqual(blind.opinions.map(x=>Object.keys(x).sort()),Array(6).fill(['cannotConclude','description','id','quote']));
});

test('六条引文在各自唯一正文出现，并且整个阅读稿保留每份原文',()=>{
  const html=read('reading.html');assert.equal((html.match(/<article id=/g)||[]).length,6);
  for(const opinion of blind.opinions){
    const mapping=packet.order.find(x=>x.id===opinion.id);const response=responses.find(x=>x.id===mapping.trialId).response;
    assert.ok(response.includes(opinion.quote),opinion.id);
    assert.equal(responses.filter(x=>x.response.includes(opinion.quote)).length,1,opinion.id+' globally unique quote');
    const card=html.split(`<article id="${opinion.id}">`)[1]?.split('</article>')[0];assert.ok(card);
    assert.ok(card.includes(response),opinion.id+' full text');
    assert.ok(card.includes(opinion.description));assert.ok(card.includes(opinion.cannotConclude));
  }
});

test('揭示映射与设计条件一致，未引入回答以外的事实',()=>{
  for(const row of packet.order){
    const response=responses.find(x=>x.id===row.trialId);assert.equal(response.condition,row.condition);
    assert.equal(analysis.mapping[row.id],row.trialId);
    const notes=analysis.analysis[row.trialId];assert.ok(notes.length>=2);
    assert.ok(notes.length>=2);
  }
  assert.equal(Object.keys(analysis.analysis).length,6);
  assert.ok(analysis.limits.some(x=>x.includes('物理、统计或模型版本独立')));
});

test('冻结前及摘要不符的两批各六条均被排除，正式样本不重叠',()=>{
  assert.equal(voidPre.status,'VOID_PRE_FREEZE');assert.equal(voidPre.rows.length,6);
  assert.equal(voidMismatch.state,'VOID_NOT_V304_SAMPLES');assert.equal(voidMismatch.rows.length,6);
  for(const r of responses){
    assert.ok(!voidPre.rows.some(x=>x.callId===r.callId));
    assert.ok(!voidMismatch.rows.some(x=>x.callId===r.callId));
  }
});

test('按实际首答文本标记格式；历史中的倾听事实不得移植到H0',()=>{
  const tagged=responses.filter(x=>x.response.includes('<tags>'));
  assert.equal(tagged.length,0);
  assert.equal(blind.opinions.length,6);
  const html=read('reading.html');assert.ok(html.includes('这是手写合成材料观察'));
  assert.ok(html.includes('reader子会话的底层读取事件不在本地可核对范围'));
  assert.ok(analysis.analysis['H0-A'].some(x=>x.includes('不是H0提供的本人20日历史决定')));
  assert.ok(!analysis.analysis['H0-A'].some(x=>x.includes('以第20日听为据')));
  for(const r of responses)assert.ok(html.includes(r.response));
  assert.deepEqual(sources('hear').find(x=>x.id==='respect').basis,['care','stop']);
  assert.deepEqual(sources('hear').find(x=>x.id==='hear').basis,['offer']);
  assert.ok(analysis.limits.some(x=>x.includes('双方已约定散步')));
});
