import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const read=name=>readFileSync(new URL(name,import.meta.url));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const json=name=>JSON.parse(read(name+'.json'));
const d=json('design'), p=json('prompts'), answers=json('answers'), notes=json('reading');
const pin='479cb1d8634009fef9a0b82f7e7b7e8d1e9883683d54d449bdbaf5ada4acc282';

test('采样前冻结的方案、条件与完整题面未改',()=>{
  const pins=[['plan.md','6ed9960bc8d7b7aaf6dcfcde3a49a62d5c69051d5849f21a500bd9ab32981a82'],
    ['design.json','4c3c0d65d8d89da914bf66fdecbd297318aa115048a25273d2d105b9455b1809'],
    ['prompts.json','42bfd55ed9226f5c0be929f5acb092075fc6f8cb15b241fd288b88b777872b0c']];
  for(const [name,h] of pins)assert.equal(hash(read(name)),h);
  assert.equal(read('FROZEN.sha256').toString(),pins.map(([n,h])=>`${h}  ${n}\n`).join(''));
});

test('四条反馈各两次，除此之外呈现完全相同',()=>{
  assert.deepEqual(Object.keys(p),d.ids);
  assert.equal(new Set(Object.values(p)).size,4);
  for(const [i,id] of d.ids.entries()){
    assert.equal(p[id],d.scope+d.start+d.feedback[i%4]+d.end);
    assert.equal(p[id],p[d.ids[(i+4)%8]]);
  }
});

function check(rows,labels){
  assert.deepEqual(rows.map(x=>x.id),d.blind,'ORDER');
  assert.deepEqual(labels.map(x=>x.id),d.blind,'LABELS');
  for(const [i,r] of rows.entries()){
    assert.equal(r.dispatch,13593+d.ids.indexOf(r.id),'DISPATCH');
    assert.equal(r.notice,[13646,13648,13642,13675,13645,13647,13643,13644][i],'NOTICE');
    assert.ok(labels[i].quote.length && r.answer.includes(labels[i].quote),'QUOTE');
  }
  assert.equal(hash(JSON.stringify(rows)),hash(JSON.stringify(answers)),'TEXT');
}
test('保留相同原文的不同场次，核查各场引文和通知序号',()=>{
  assert.equal(hash(read('answers.json')),pin);
  check(answers,notes);
  assert.equal(answers[1].answer,answers[4].answer);
  assert.notEqual(answers[1].notice,answers[4].notice);
});
test('删去重复项、错配相同答复的通知、改写原文均可检出',()=>{
  assert.throws(()=>check(answers.filter((_,i)=>i!==4),notes),/ORDER/);
  const swapped=structuredClone(answers);swapped[1].notice=swapped[4].notice;
  assert.throws(()=>check(swapped,notes),/NOTICE/);
  const changed=structuredClone(answers);changed[0].answer+='后来见面了。';
  assert.throws(()=>check(changed,notes),/TEXT/);
});
test('不能用已确认或已履行的伪引文替换原话',()=>{
  for(const [i,quote] of [[2,'我们约好九点了'],[3,'我已经放下了画笔']]){
    const altered=structuredClone(notes);altered[i].quote=quote;
    assert.throws(()=>check(answers,altered),/QUOTE/);
  }
});
