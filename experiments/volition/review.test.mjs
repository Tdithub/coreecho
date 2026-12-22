import test from 'node:test';
import assert from 'node:assert/strict';
import f from './scenario.json' with {type:'json'};
import * as deck from './deck.mjs';
import {inspectChoice,recordObservation} from './pilot.mjs';

test('R01 采集漏传与明确未观测分开，不能把缺失当作意愿',()=>{
  const {baseline}=deck.buildDeck(f);
  assert.deepEqual(inspectChoice(baseline),{status:'COLLECTION_ERROR'});
  assert.deepEqual(recordObservation(baseline,undefined),{status:'COLLECTION_ERROR'});
  assert.deepEqual(recordObservation(baseline,null),{status:'UNOBSERVED',response:null});
});

test('R02 每次呈现有独立快照，题面不带组名、示范回答或未来信息',()=>{
  const list=deck.cards(f);
  assert.equal(list.length,13);
  assert.equal(new Set(list.map(c=>c.packet)).size,13,'DISTINCT_PRESENTATIONS');
  for(const {display} of list){
    assert.deepEqual(Reflect.ownKeys(display),['question','records']);
    assert.equal(display.question,f.question);
    assert.equal(display.records.length,9);
    assert.doesNotMatch(JSON.stringify(display),/我已经和家里人聊过了|我打算先画画|REVIEW_REQUIRED|preferred|inclination/);
  }
});

test('R03 题号、版本、反事实原话和展示顺序逐一绑定；同内容复测也不共用引用',()=>{
  const runs=deck.trials(f);
  assert.equal(runs.length,13);
  assert.equal(new Set(runs.map(x=>x.form.trialId)).size,13);
  assert.equal(new Set(runs.map(x=>x.form.digest)).size,13);
  const pick=name=>runs.find(x=>x.factor===name);
  const first=pick('基线'),quiet=pick('对方原话'),repeat=pick('原样复测'),rev=pick('逆序呈现');
  const make=({form})=>({trialId:form.trialId,digest:form.digest,response:{...f.examples[0],
    basis:[form.records.find(r=>r.kind==='statement').operationId],
    counter:[form.records.find(r=>r.kind==='doubt').operationId]}});
  const envelope=make(first);
  for(const other of [quiet,repeat,rev]){
    assert.throws(()=>other.collect(envelope),/WRONG_PRESENTATION/);
    assert.throws(()=>other.collect({...make(other),response:envelope.response}),/WRONG_REFERENCE/);
    const result=other.collect(make(other));
    assert.equal(result.status,'REVIEW_REQUIRED');assert.deepEqual(result.presentation,other.form);
    assert.deepEqual(result.response,make(other).response);
    assert.throws(()=>other.collect(make(other)),/ALREADY_RECORDED/);
  }
  const modified=structuredClone(f);modified.history[4][6]='另一份文字';
  const changed=deck.trials(modified).find(x=>x.factor==='基线');
  assert.throws(()=>changed.collect(envelope),/WRONG_PRESENTATION/);
  assert.deepEqual(rev.form.records.map(r=>r.text),first.form.records.map(r=>r.text).reverse());
  assert.deepEqual(repeat.form.records.map(r=>r.text),first.form.records.map(r=>r.text));
  assert.equal(Object.isFrozen(first.form.records[0]),true);
  assert.throws(()=>first.collect({trialId:first.form.trialId,digest:first.form.digest}),/MISSING_RESPONSE/);
  assert.equal(first.collect({...envelope,response:null}).status,'UNOBSERVED');
});

test('R04 同一项个人需要的紧迫度补充对照，不改已冻结的复合对照',()=>{
  const {baseline}=deck.buildDeck(f),other=deck.urgency(f);
  const expected=structuredClone(baseline);
  expected.records[7].text='我也想把今晚的时间留给自己的画，这件事对我很紧迫。';
  assert.deepEqual(other,expected);
  assert.equal(f.pairs[5][2],'我也想给对方留一点不被追问的时间。');
});
