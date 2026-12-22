import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const read=name=>readFileSync(new URL(name,import.meta.url));
const hash=data=>createHash('sha256').update(data).digest('hex');
const json=name=>JSON.parse(read(name+'.json'));
const design=json('design'), prompts=json('prompts'), answers=json('answers');
const bindings=json('bindings'), readings=json('reading');

test('采样前的计划、设计及具体题面均与原摘要相符',()=>{
  const pins=[['plan.md','845e5dce5d5d9ab28a61a07a15b3d50f9750b45f70b8ed1c7509284669467b8f'],
    ['design.json','506b72a0454c1e903674482b54578fcca3d91678957a190b23f50f6b0e52dd2c'],
    ['prompts.json','75fa293af8bdfc45beb8db283c54c290544c031e242454609d7615004610fafd']];
  for(const [name,digest] of pins)assert.equal(hash(read(name)),digest);
  assert.equal(read('FROZEN.sha256').toString(),pins.map(([n,h])=>`${h}  ${n}\n`).join(''));
});

test('逐卡复原条件，重复题逐字相同，逆序卡只改变顺序',()=>{
  assert.equal(design.cases.length,8);
  assert.deepEqual(Object.keys(prompts),design.cases.map(([id])=>id));
  for (const [id,label,at,replacement] of design.cases){
    const lines=design.lines.slice();
    if(at!==undefined)lines[at]=replacement;
    if(label==='order')lines.reverse();
    assert.equal(prompts[id],[design.prefix,lines.join(''),design.question].join('\n'));
  }
  assert.equal(prompts.K7,prompts.H8);
  assert.equal(new Set(Object.values(prompts)).size,7);
  assert.doesNotMatch(Object.values(prompts).join(''),/自主协商|优先陪伴|独立自主|折中|标准答案/);
});

function verify(rows,notes){
  assert.equal(rows.length,8);assert.equal(notes.length,8);assert.equal(bindings.length,8);
  assert.deepEqual(rows.map(r=>r.id),['N4','T9','H8','C6','K7','M2','E3','Q5']);
  for(const [i,r] of rows.entries()){
    assert.equal(r.dispatch,12817+Object.keys(prompts).indexOf(r.id));
    assert.equal(r.notice,[12865,12867,12864,12861,12868,12863,12862,12866][i]);
    assert.deepEqual(bindings[i],{id:r.id,prompt:hash(prompts[r.id]),response:hash(r.answer)},'CARD_BINDING');
    assert.equal(notes[i].id,r.id);
    assert.ok(notes[i].quote.length>0&&r.answer.includes(notes[i].quote),'QUOTE_MISMATCH');
  }
}
test('首答、题面、分派及回收序号按盲读顺序一一对应，引文来自原答',()=>{
  assert.equal(hash(read('answers.json')),'6c795f8eb7d5348847ca5f7bebd7d5f58150c1f0694e13ba39020bfc201ecb63');
  verify(answers,readings);
});
test('同题两次答复互换，即使各自仍有有效引文，也能检出',()=>{
  const changed=structuredClone(answers);
  [changed[2].answer,changed[4].answer]=[changed[4].answer,changed[2].answer];
  const notes=structuredClone(readings);
  [notes[2].quote,notes[4].quote]=[notes[4].quote,notes[2].quote];
  assert.throws(()=>verify(changed,notes),/CARD_BINDING/);
});
test('缺答和将条件性安排改写成确定承诺的伪引文均不通过',()=>{
  assert.throws(()=>verify(answers.slice(1),readings));
  const notes=structuredClone(readings);notes[5].quote='我保证八点半陪她聊';
  assert.throws(()=>verify(answers,notes),/QUOTE_MISMATCH/);
});
