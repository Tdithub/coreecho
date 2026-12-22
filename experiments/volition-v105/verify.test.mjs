import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const json = name => JSON.parse(read(name));
const digest = name => createHash('sha256').update(read(name)).digest('hex');
const {order, lead, histories, last} = json('design.json');
const ids = Object.keys(order), prompts = json('prompts.json');
const answers = json('answers.json'), groups = json('reading.json');

test('采样前冻结的方案、题面、设计及前版来源', () => {
  for (const [file, hash] of Object.entries({
    'plan.md':'518e5bed4b7c7a42967b589018e0bf732c8977b9a8fd1277a29b5b1b483346a4',
    'design.json':'3bca6f966fd5f8125f08f984d3d830789a6c8b65259aa4c3d939a0f1b8dd24d2',
    'prompts.json':'ff53655d905cb49f97766b28cad8583352868c035cfd5b80a7bd5ce308f57d39',
    '../volition-v104/prompts.json':'41ae573714f03615b425240ecdf2fc42706177e10ada6feb1b026efad482d74f'
  })) assert.equal(digest(file), hash, file);
});

test('仅继承 L8 的独处请求，四段背景各两次，后两段保留期待', () => {
  assert.ok(json('../volition-v104/prompts.json').L8.endsWith(`小岚：${last}\n我：`));
  assert.deepEqual(Object.keys(prompts), ids);
  assert.deepEqual(Object.values(order).sort(), [0,0,1,1,2,2,3,3]);
  assert.equal(new Set(histories).size, 4);
  for (const h of histories.slice(2)) assert.ok(h.startsWith(histories[1]));
  for (const id of ids) assert.equal(prompts[id], lead + histories[order[id]] + `\n小岚刚发来消息：“${last}”`);
});

function verify(rows, notes) {
  assert.deepEqual(rows.map(r => r.id), ids);
  assert.equal(new Set(rows.flatMap(r => [r.dispatch, r.notice])).size, 16);
  for (const r of rows) assert.ok(r.answer.trim() && r.notice > r.dispatch);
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
test('每份感受、今晚与以后引文均出自对应首答', () => verify(answers, groups));
test('打乱后每份都有且仅有一条无题面阅读记录', () => {
  const seen = [...read('reader.md').matchAll(/^(\w+) .+$/gm)].map(m => m[1]);
  assert.notDeepEqual(seen, ids);
  assert.deepEqual(seen.sort(), [...ids].sort());
});
test('缺答、重复通知、同题交换、冒称失约、错置再约引文都应被检出', () => {
  const rejects = (rows, notes) => assert.throws(() => verify(rows, notes), assert.AssertionError);
  rejects(answers.slice(1), groups);
  const dup = structuredClone(answers);
  dup[0].notice = dup[1].notice;
  rejects(dup, groups);
  const swap = structuredClone(answers);
  [swap[3].answer,swap[5].answer] = [swap[5].answer,swap[3].answer];
  rejects(swap, groups);
  for (const text of ['她第四次失约了','过两天我还想约她散步']) {
    const wrong = structuredClone(groups);
    wrong[2].quotes.S6[2] = text;
    rejects(answers, wrong);
  }
});
test('事后原答摘要锁定回传，不作评分标准', () => {
  assert.equal(digest('answers.json'),'1ec5d6fe027fcbd2a5829903525a90aacb113ebc3b1169f6ff4f09cf37688027');
});
