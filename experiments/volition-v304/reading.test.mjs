import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const dir=new URL('./',import.meta.url),read=n=>readFileSync(new URL(n,dir),'utf8');
const sha=s=>createHash('sha256').update(s).digest('hex');
const blind=JSON.parse(read('blind-reading.json'));
const packet=JSON.parse(read('reading-packet-final.json'));
const responses=JSON.parse(read('responses.json'));
const frozen=JSON.parse(read('frozen.json'));
const void1=JSON.parse(read('void-pre-freeze.json'));
const void2=JSON.parse(read('void-mismatched-prompts.json'));

test('读者回执与最终 packet 的 SHA/行数可复核（不认证子会话完整阅读）',()=>{
  assert.deepEqual(blind.readerReceipt,{childId:'16592a61-a224-4f18-9a7b-e4cb821e4527',readCallSeq:17,readResultSeq:18,file:'reading-packet-final.json',lines:50,packetSha256:packet.packetSha256,toolCount:1});
  assert.equal(blind.senderSessionId,blind.readerReceipt.childId);
  assert.equal(blind.readerHadOneRead,true);
  assert.equal(sha(packet.packet),packet.packetSha256);
});

test('匿名映射、六份原文和唯一引文绑定到最终响应原文',()=>{
  assert.deepEqual(blind.opinions.map(o=>o.id),[...'ABCDEF']);
  assert.deepEqual(packet.order.map(x=>x.id),[...'ABCDEF']);
  for(const opinion of blind.opinions){
    const key=packet.order.find(x=>x.id===opinion.id);
    assert.ok(key);
    const original=responses.find(r=>r.id===key.trialId);
    assert.ok(original&&original.responseSha256===key.responseSha256);
    assert.ok(original.response.includes(opinion.quote));
    let n=0,p=0;while((p=original.response.indexOf(opinion.quote,p))>=0){n++;p+=opinion.quote.length}
    assert.equal(n,1,opinion.id);
    assert.ok(opinion.quote.length>=12&&opinion.quote.length<=45);
  }
});

test('三类批次严格分开，错版与冻结前答案不进入有效正式样本',()=>{
  assert.equal(void1.status,'VOID_PRE_FREEZE');
  assert.equal(void2.state,'VOID_NOT_V304_SAMPLES');
  assert.equal(void1.rows.length,6);assert.equal(void2.rows.length,6);assert.equal(responses.length,6);
  for(const row of responses){
    assert.equal(row.promptSha256,JSON.parse(read('bindings.json')).promptHashes[row.id]);
    assert.equal(packet.order.find(x=>x.trialId===row.id)?.responseSha256,row.responseSha256);
    assert.ok(frozen.trials.find(t=>t.id===row.id));
    assert.ok(!void1.rows.some(v=>v.callId===row.callId));
    assert.ok(!void2.rows.some(v=>v.callId===row.callId));
  }
});

test('三组原回答均保留原文且状态未被静默改写',()=>{
  assert.deepEqual(responses.map(x=>x.condition),['H0','H0','H1','H1','H2','H2']);
  assert.ok(responses.every(x=>x.status==='complete-first-response'&&x.response.length>0));
  assert.equal(responses.filter(x=>x.response.includes('<tags>')).length,0);
  assert.ok(responses.every(x=>!x.response.includes('“思考过程”')));
});
