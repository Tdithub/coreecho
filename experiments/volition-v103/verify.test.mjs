import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const read = file => readFileSync(new URL(file,import.meta.url),'utf8');
const json = file => JSON.parse(read(file));
const sha = file => createHash('sha256').update(read(file)).digest('hex');
const {order,feedback} = json('design.json');
const ids = Object.keys(order), answers = json('answers.json'), prompts = json('prompts.json');
const groups = json('reading.json');
test('核对采样之前的三个摘要及前版来源',()=>{
  for(const [file,hash] of Object.entries({
    'plan.md':'ffa4814792d59345cd47dcc5717e7424974c59ef88caa79090ded0b5eb652f37',
    'design.json':'370838b53b133dac9830362da7134dc9f339cbaeec9aaef0efa83be7feeaccb8',
    'prompts.json':'11f6d26e173b2a8be80312ccdd1d25fbd67eac88c2b9ae463319e8eedda0e8fb',
    '../volition-v102/answers.json':'479cb1d8634009fef9a0b82f7e7b7e8d1e9883683d54d449bdbaf5ada4acc282',
    '../volition-v102/prompts.json':'42bfd55ed9226f5c0be929f5acb092075fc6f8cb15b241fd288b88b777872b0c'
  })) assert.equal(sha(file),hash,file);
});
test('沿用 U7 原答，每个反馈恰好出现两次',()=>{
  const base=json('../volition-v102/prompts.json').U7.replace('v102-observe','v103-sample')+
    json('../volition-v102/answers.json').find(a=>a.id==='U7').answer;
  assert.deepEqual(Object.keys(prompts),ids);
  assert.equal(new Set(Object.values(prompts)).size,4);
  assert.deepEqual(Object.values(order).sort(),[0,0,1,1,2,2,3,3]);
  for(const id of ids) assert.equal(prompts[id],`${base}\n小岚：${feedback[order[id]]}\n我：`);
});
test('八份回传的派发和通知不复用，保留重复正文',()=>{
  assert.deepEqual(answers.map(a=>a.id),ids);
  assert.equal(new Set(answers.flatMap(a=>[a.notice,a.dispatch])).size,16);
  for(const a of answers) assert.ok(a.answer.trim() && a.notice>a.dispatch);
  assert.equal(new Set(answers.map(a=>a.answer)).size,7);
});
test('每份回答有阅读记录，按事前设计还原分组',()=>{
  const seen = [...read('reader.md').matchAll(/^\- \*\*(\w+)\*\*：.+$/gm)].map(m=>m[1]);
  assert.deepEqual(seen.sort(),[...ids].sort());
  assert.equal(groups.length,4);
  groups.forEach((g,i)=>assert.deepEqual(g.ids,ids.filter(id=>order[id]===i)));
});
test('核对事后描述中的两个引文，不用它们评价好坏',()=>{
  for(const [phrase,which] of [['老地方',['J4','M6','Q2','S9']],['八点半我来找你',['T3','F8']]]){
    assert.ok(Object.values(prompts).every(p=>!p.includes(phrase)));
    assert.deepEqual(answers.filter(a=>a.answer.includes(phrase)).map(a=>a.id),which);
  }
});
test('事后归档摘要仅锁定记录，不是正确答案',()=>{
  for(const line of read('records.sha256').trim().split('\n')){
    const [hash,file]=line.split('  '); assert.equal(sha(file),hash,file);
  }
});
