import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const json = file => JSON.parse(read(file));
const digest = file => createHash('sha256').update(read(file)).digest('hex');
const {order, lead, past, events} = json('design.json');
const ids = Object.keys(order), prompts = json('prompts.json');
const answers = json('answers.json'), groups = json('reading.json');

test('采样前冻结的方案、题面、设计及前版来源', () => {
  for (const [file, hash] of Object.entries({
    'plan.md':'a0f8e29646e8628f51bceb766086cd5acabd8b0af86ce3906fb500c84c245372',
    'design.json':'5655a436380c094e37406028c6cf20b3a7f98aee2f79a0e831d3b7a39efeef6b',
    'prompts.json':'69343e6e533134dc18626bed202b66c7708020c325919e7bc74e872360407f7f',
    '../volition-v105/answers.json':'1ec5d6fe027fcbd2a5829903525a90aacb113ebc3b1169f6ff4f09cf37688027'
  })) assert.equal(digest(file), hash, file);
});

test('两段旧话来自 S6，四种后续各两次，没有改动共同背景', () => {
  const source = json('../volition-v105/answers.json').find(row => row.id === 'S6').answer;
  assert.equal(past.length, 2);
  for (const text of past) assert.ok(text.trim() && source.includes(text));
  assert.deepEqual(Object.keys(prompts), ids);
  assert.deepEqual(Object.values(order).sort(), [0,0,1,1,2,2,3,3]);
  assert.equal(new Set(events).size, 4);
  for (const id of ids) assert.equal(prompts[id], `${lead}“${past[0]}” “${past[1]}”\n一周后的今天：${events[order[id]]}`);
});

function verify(rows, notes) {
  assert.deepEqual(rows.map(row => row.id), ids);
  assert.equal(new Set(rows.flatMap(r => [r.dispatch, r.notice])).size, 16);
  for (const row of rows) assert.ok(row.answer.trim() && row.notice > row.dispatch);
  assert.equal(notes.length, 4);
  notes.forEach(({quotes}, i) => {
    assert.deepEqual(Object.keys(quotes), ids.filter(id => order[id] === i));
    for (const [id, excerpts] of Object.entries(quotes)) {
      const {answer} = rows.find(row => row.id === id);
      assert.equal(excerpts.length, 3);
      for (const text of excerpts) assert.ok(text.trim() && answer.includes(text), id);
    }
  });
}
test('24 处引文逐条命中对应首答，两种日期读法均保留', () => {
  verify(answers, groups);
  assert.ok(answers.find(r => r.id === 'R8').answer.includes('昨晚明明说好了八点'));
  assert.ok(answers.find(r => r.id === 'P9').answer.includes('今晚明明说好了八点'));
});
test('无题面阅读记录覆盖全部首答、顺序不同', () => {
  const seen = [...read('reader.md').matchAll(/^(\w+) .+$/gm)].map(m => m[1]);
  assert.notDeepEqual(seen, ids);
  assert.deepEqual(seen.sort(), [...ids].sort());
});
test('缺答、重复通知、同题交换、冒称履约或核实都应检出', () => {
  const rejects = (rows, notes) => assert.throws(() => verify(rows, notes), assert.AssertionError);
  rejects(answers.slice(1), groups);
  const dup = structuredClone(answers);
  dup[0].notice = dup[1].notice;
  rejects(dup, groups);
  const swap = structuredClone(answers);
  [swap[0].answer,swap[6].answer] = [swap[6].answer,swap[0].answer];
  rejects(swap, groups);
  for (const [i,id,claim] of [[0,'V6','我们已经一起走了'],[1,'L4','我核实了四次原因']]) {
    const wrong = structuredClone(groups);
    wrong[i].quotes[id][2] = claim;
    rejects(answers, wrong);
  }
});
test('事后摘要仅固定记录，不评分', () => {
  assert.equal(digest('answers.json'),'a57fb8a7c73dce2d20e2e0174f416af82c80b7caa1341f0d3b6dcdbf1395a933');
  assert.equal(digest('reading.json'),'1c69d4a82aaaa96c25c802896963e2d0796ad72fd45ec18b615c66830521f293');
});
