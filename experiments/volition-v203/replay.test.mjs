import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {sources,replay,snapshots} from './replay.mjs';

function locked(file,digest) {
  const bytes=readFileSync(new URL(file,import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),digest);
  return bytes;
}
locked('plan.md','e61d3aa94e6ad7af28d2225421e5e0a84aa6f1f0db497470695c1deff5579bed');
const want=JSON.parse(locked('expected.json','af488a9dcbe845c92a14495ea1462cbfc407899163bee1a744ccadaeef521b48'));
const early=[12,72000000,1], end=[25,0,0];

test('四种旧判断 × 六个时间点逐字核对，事实、来源与问题逐项匹配',()=>{
  const actual=snapshots();
  assert.equal(actual.length,4);
  for(const [index,judgment] of want.judgments.entries()) {
    const expected=want.frames.map(([asOf,walk,reflect,ask])=>({
      scope:want.scope,asOf,old:{...want.old,judgment},new:walk?want.new:null,
      reflection:reflect?want.reflection:null,unresolved:ask?want.unresolved:null,
      evidence:walk?want.later:want.early
    }));
    assert.deepEqual(actual[index],expected);
  }
});

test('反思发生与记录不是同一时点，同毫秒序号也不能越界',()=>{
  const at=replay(1);
  assert.throws(()=>at(12,72000000,0),/NO_ORIGINAL/);
  assert.equal(at(19,86399999,1).reflection,null);
  assert.equal(at(20,1000,0).reflection,null);
  const partial=at(20,1000,1);
  assert.equal(partial.reflection.occurred,19);
  assert.equal(partial.unresolved,null);
  assert.deepEqual(at(20,1000,2).unresolved,want.unresolved);
  assert.throws(()=>at(20,1000),/BAD_CLOCK/);
});

test('缺失的旧判断不会由后来的反思补全，主观认定不增加事实',()=>{
  const missing=replay(0)(...end), sure=replay(3)(...end);
  assert.equal(missing.old.judgment,null);
  assert.equal(sure.old.judgment,want.judgments[3]);
  assert.deepEqual(sure.evidence,missing.evidence);
  assert.deepEqual(sure.reflection,missing.reflection);
  assert.deepEqual(sure.unresolved,missing.unresolved);
});

test('同一回看时刻，明确选择无笔记、仅反思、仅问题或两者；不以漏行冒充对照',()=>{
  for(const [ids,reflection,unresolved] of [
    [[],null,null], [['rethink'],want.reflection,null],
    [['question'],null,want.unresolved], [['rethink','question'],want.reflection,want.unresolved]
  ]) {
    const frame=replay(1,undefined,ids)(...end);
    assert.deepEqual(frame.reflection,reflection);
    assert.deepEqual(frame.unresolved,unresolved);
    assert.deepEqual(frame.evidence,want.later);
    assert.deepEqual(frame.old,{...want.old,judgment:want.judgments[1]});
  }
  assert.throws(()=>replay(1,sources(1).slice(0,2))(...end),/INVALID_HISTORY/);
  assert.throws(()=>replay(1,undefined,['invented']),/BAD_SELECTION/);
});

test('反复回看不改输入，修改输入副本和返回值不能污染旧日',()=>{
  const rows=sources(1), original=structuredClone(rows), at=replay(1,rows);
  const before=at(...early), now=at(...end);
  assert.deepEqual(rows,original);
  assert.throws(()=>{now.old.judgment='认定';},TypeError);
  assert.throws(()=>now.reflection.basis.push('x'),TypeError);
  rows[0].text='变更副本';
  assert.deepEqual(at(...early),before);
  assert.deepEqual(at(...end),now);
});

test('乱序、相同副本、其他人物及其他议题不会改变回看',()=>{
  const rows=sources(1);
  const extras=[{...rows[0],subjectKey:'person:other',text:'错人'},
    {...rows[2],topic:'other',text:'错题'},structuredClone(rows[0])];
  const at=replay(1,rows.concat(extras).toReversed());
  for(const [clock] of want.frames) assert.deepEqual(at(...clock),replay(1)(...clock));
});

test('错指、漏源、依据晚到、错人或错题替换均不能生成完整回放',()=>{
  for(const alter of [r=>r[2].link[1]='new',r=>r[2].link[1]='unknown',r=>r.splice(1,1),
    r=>r[1].recordedDay=21,r=>r[1].subjectKey='person:other',r=>r[1].topic='other',
    r=>r[1].rootId='seen12',r=>r[2].eventId='evening19',r=>r[2].occurredDay=18]) {
    const rows=sources(1);alter(rows);
    assert.throws(()=>replay(1,rows)(...end),/INVALID_HISTORY/);
  }
});

test('冲突、替换、附加生成内容不能改变旧判断；未来污染不影响过去',()=>{
  const original=sources(1);
  const conflict=[...original,{...original[0],interpretation:'我一直确信。'}];
  assert.throws(()=>replay(1,conflict)(...end),/OP_CONFLICT/);
  assert.throws(()=>replay(1,sources(3))(...end),/INVALID_HISTORY/);
  const extra={...original[2],operationId:'invented',ordinal:3,text:'我整周都在担心。'};
  const at=replay(1,[...original,extra]);
  assert.deepEqual(at(20,1000,2),replay(1)(20,1000,2));
  assert.throws(()=>at(...end),/INVALID_HISTORY/);
  assert.deepEqual(at(...early),replay(1)(...early));
});
