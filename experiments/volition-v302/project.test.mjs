import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {replay} from '../volition-v301/history.mjs';
import {deck,prompt} from './deck.mjs';

const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const sha=text=>createHash('sha256').update(text).digest('hex');
const design=JSON.parse(read('design.json'));
const expected=JSON.parse(read('expected.json'));

test('冻结设计与预期；新邀请提示匹配题面',()=>{
  assert.ok(sha(read('plan.md')).length===64);
  assert.ok(sha(read('design.json')).length===64);
  assert.ok(sha(read('expected.json')).length===64);
  assert.match(prompt(0),/这周末一起散步吗/);
});

test('四层来源 ID、完整渲染文字、依据理由逐条核对独立预期',()=>{
  const prompts=deck();
  assert.deepEqual(Object.keys(design.responses).filter(id=>design.primary.includes(id)).map(id=>prompts[id]),design.primary.map(id=>prompt(design.responses[id].layer)));
  for(let layer=0;layer<design.layers.length;layer++) {
    const ids=design.layers[layer].map(([id])=>id);
    assert.deepEqual(ids,expected.layers[layer].ids);
    assert.equal(prompt(layer).split('\n').slice(2).join('\n'),expected.layers[layer].lines.join('\n'));
    assert.equal(new Set(ids).size,ids.length);
  }
});

test('来源截面、此前边界和当前选择分别落在正确记录点',()=>{
  const promptRows=[prompt(0),prompt(1),prompt(2),prompt(3)];
  assert.doesNotMatch(promptRows[0],/我很想知道|我决定暂时不问|请别再问/);
  assert.match(promptRows[1],new RegExp(expected.hold));
  assert.match(promptRows[2],new RegExp(expected.reason));
  assert.match(promptRows[3],new RegExp(expected.newChoices.hear));
  assert.doesNotMatch(promptRows[2],new RegExp(expected.newChoices.hear));
  assert.equal(replay('hear')(20,0,1).entries.some(r=>r.id==='hear'),false);
  assert.equal(replay('hear')(20,0,2).entries.at(-1).id,'hear');
  assert.throws(()=>prompt(4),/BAD_LAYER/);
  assert.deepEqual(replay('hear')(15,0,2).entries.slice(-1).map(r=>r.id),['respect']);
});
