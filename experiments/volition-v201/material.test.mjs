import test from 'node:test';
import assert from 'node:assert/strict';
import {project} from './material.mjs';
import {deck,inputs,validate} from './deck.mjs';

test('先核实 M2 非空和 V0 来源，再核对逐层原文，遮蔽不是漏取',()=>{
  const {rows,design,expected} = inputs();
  const packet = project(rows,design);
  assert.equal(packet.pieces.length,4);
  assert.deepEqual(packet.pieces.map(p=>p.root),['seen12','seen12','heard15','seen17']);
  assert.deepEqual(packet.audit.pending,['tired']);
  const prompts = deck();
  assert.deepEqual(Object.values(design.order).sort(),[0,0,1,1,2,2,3,3]);
  for (const [id,i] of Object.entries(design.order)) {
    const lines = expected.cards[i].map(k=>expected.allowed[k][1]);
    assert.equal(prompts[id],[design.lead,...lines,design.current].join('\n'));
    assert.doesNotMatch(prompts[id],/干扰|旧想法|以后再也不等了|seen12|shared.walk|pending/);
  }
});
test('乱序、相同副本及错人错题和未来行不改变投影',()=>{
  const {rows,design} = inputs();
  const original = project(rows,design);
  const clean = rows.filter(r=>['old','said','walk'].includes(r.operationId));
  assert.deepEqual(project([...clean.toReversed(),clean[0]],design),original);
  assert.deepEqual(project(rows.toReversed(),design),original);
  assert.throws(()=>project([...rows,{...clean[0],text:'不一致'}],design),/OP_CONFLICT/);
});
test('时间切片真实消费记录时点和顺序，不提前读取解释或同行',()=>{
  const {rows,design} = inputs();
  const ids = asOf=>project(rows,{...design,asOf}).pieces.map(p=>p.id);
  assert.deepEqual(ids([12,72000000,1]),['old:experience','old:feeling']);
  assert.deepEqual(ids([15,72000000,1]),['old:experience','old:feeling','said:statement']);
  assert.equal(ids([20,64800000,2]).at(-1),'later:experience');
});
test('材料来自实际投影，原感受和陈述分别可扰动；替换后拒绝呈现',()=>{
  const {rows,design,expected} = inputs();
  for (const [id,field,piece] of [['old','affect','old:feeling'],['said','text','said:statement'],['walk','text','walk:experience']]) {
    const changed = structuredClone(rows);
    changed.find(r=>r.operationId===id)[field]='测试替换';
    const packet=project(changed,design);
    assert.deepEqual(packet.pieces.filter(p=>p.line.includes('测试替换')).map(p=>p.id),[piece]);
    assert.throws(()=>validate(packet,design,expected),/BAD_EVIDENCE|BAD_SOURCE/);
  }
});
test('未采信、空检索、伪造证据根或越层均不出题',()=>{
  const {rows,design,expected} = inputs();
  const filtered = rows.map(r=>r.operationId==='old'?{...r,claimStatus:'pending'}:r);
  const packet = project(filtered,design);
  assert.deepEqual(packet.pieces.map(p=>p.id),['said:statement','walk:experience']);
  for (const p of [packet,project([],design)]) assert.throws(()=>validate(p,design,expected),/BAD_EVIDENCE/);
  const fake = project(rows,design); fake.pieces[1].root='independent';
  assert.throws(()=>validate(fake,design,expected),/BAD_SOURCE/);
  const bleed = project(rows,design); bleed.pieces[3].later=false;
  assert.throws(()=>validate(bleed,design,expected),/BAD_LAYER/);
});
