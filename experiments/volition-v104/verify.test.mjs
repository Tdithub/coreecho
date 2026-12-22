import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const json = name => JSON.parse(read(name));
const hash = name => createHash('sha256').update(read(name)).digest('hex');
const {order, feedback} = json('design.json');
const ids = Object.keys(order), prompts = json('prompts.json');
const rows = json('answers.json'), groups = json('reading.json');

test('采样前的三个摘要与上轮两份来源一致', () => {
  for (const [name, digest] of Object.entries({
    'plan.md':'7fc7b45ba66765466755b1f5007ce19060eeee80bc02e398aa51af81d33435d2',
    'design.json':'bcba33d05788da65c2abd99f20ff23080210e3096cebe85857f0e45df43d83d1',
    'prompts.json':'41ae573714f03615b425240ecdf2fc42706177e10ada6feb1b026efad482d74f',
    '../volition-v103/prompts.json':'11f6d26e173b2a8be80312ccdd1d25fbd67eac88c2b9ae463319e8eedda0e8fb',
    '../volition-v103/answers.json':'7b36d4d9a93a3cee32bf7b701d7c608e54d840cfc7ef498a33242340da4fa7c1'
  })) assert.equal(hash(name), digest, name);
});

test('逐题复原 T3，四种反馈各两次', () => {
  const base = json('../volition-v103/prompts.json').T3.replace('v103-sample','v104-sample') +
    json('../volition-v103/answers.json').find(a => a.id === 'T3').answer;
  assert.deepEqual(Object.keys(prompts), ids);
  assert.deepEqual(Object.values(order).sort(), [0,0,1,1,2,2,3,3]);
  assert.equal(new Set(feedback).size, 4);
  for (const id of ids) assert.equal(prompts[id], `${base}\n小岚：${feedback[order[id]]}\n我：`);
});

function check(records, readings) {
  assert.deepEqual(records.map(r => r.id), ids);
  assert.equal(new Set(records.flatMap(r => [r.dispatch,r.notice])).size, 16);
  for (const r of records) assert.ok(r.answer.trim() && r.notice > r.dispatch);
  assert.equal(readings.length, 4);
  readings.forEach((group, i) => {
    assert.deepEqual(group.ids, ids.filter(id => order[id] === i));
    assert.ok(group.quote.trim());
    for (const id of group.ids) assert.ok(records.find(r => r.id === id).answer.includes(group.quote));
  });
}

test('引文仅在对应原答中核查，不靠题干命中', () => check(rows, groups));
test('无题面阅读逐份覆盖且顺序不同', () => {
  const seen = [...read('reader.md').matchAll(/^- (\w+)：.+$/gm)].map(m => m[1]);
  assert.notDeepEqual(seen, ids);
  assert.deepEqual(seen.sort(), [...ids].sort());
});
test('缺答、复用通知、错组、拿前文来访计划替代暂停均须检出', () => {
  assert.throws(() => check(rows.slice(1), groups), assert.AssertionError);
  const dup = structuredClone(rows);
  dup[0].notice = dup[1].notice;
  assert.throws(() => check(dup, groups), assert.AssertionError);
  assert.throws(() => check(rows, groups.toReversed()), assert.AssertionError);
  const wrong = structuredClone(groups);
  wrong[3].quote = '八点半我来找你';
  assert.throws(() => check(rows, wrong), assert.AssertionError);
});
test('事后归档清单不得缺项，不充当标准答案', () => {
  const lines = read('records.sha256').trim().split('\n').map(line => line.split('  '));
  assert.deepEqual(lines.map(([,name]) => name), ['answers.json','reader.md','reading.json']);
  for (const [digest,name] of lines) assert.equal(hash(name), digest, name);
});
