// [localpatch:memory-find] 她「自己翻」的检索判据：词解析 / 命中排序 / 缺失词 / 游标 / 过滤。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FIND_CONFIG, parseFindQuery, findDocuments, encodeCursor, decodeCursor,
} from '../src/memory-find.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T10:00:00+08:00');
const docs = [
  { id: 'd1', kind: 'diary', title: '12-01', at: T0, text: '今天他修了一整天电脑，说是"一直修"' },
  { id: 'd2', kind: 'diary', title: '12-02', at: T0 + DAY, text: '聊到认知模型，他说目的→行动→反馈→认知→记忆' },
  { id: 'r1', kind: 'room', title: '本子', at: T0 + 2 * DAY, text: '记住他爱吃麻辣火锅，还有冰可乐' },
  { id: 's1', kind: 'self', title: '我', at: T0 + 3 * DAY, text: '我是一头会偷吃 token 的鲸鱼' },
  { id: 'g1', kind: 'digest', title: '昨天', at: T0 + 3 * DAY, text: '他说要记住边界' },
];

test('查询解析：空白切词、去重、最多 5 个、超长截断', () => {
  assert.deepEqual(parseFindQuery('  电脑  修  '), ['电脑', '修']);
  assert.deepEqual(parseFindQuery('电脑 电脑 修'), ['电脑', '修'], '去重');
  assert.equal(parseFindQuery('a b c d e f g').length, 5, '最多 5 个词');
  assert.equal(parseFindQuery('').length, 0);
  assert.ok(parseFindQuery('x'.repeat(500)).every((t) => t.length <= 120), '超长查询截断');
});

test('原话查找：按命中词数 → 时间排序，带片段', () => {
  const r = findDocuments({ query: '电脑 修', docs });
  assert.equal(r.hits.length, 1, '只有 d1 两个词都命中');
  assert.equal(r.hits[0].id, 'd1');
  assert.equal(r.hits[0].score, 2, '命中 2 个词');
  assert.ok(r.hits[0].snippet.includes('电脑'), '片段含命中词');
  assert.equal(r.total, 1);

  // 单词命中多条：新时间靠前
  const t = findDocuments({ query: '记住', docs });
  assert.deepEqual(t.hits.map((h) => h.id), ['g1', 'r1'], '同为 1 个命中词时新的在前');
  assert.equal(t.total, 2);
});

test('missing：一条都没命中的词单独列出来（帮她换词再试）', () => {
  const r = findDocuments({ query: '电脑 量子纠缠', docs });
  assert.deepEqual(r.missing, ['量子纠缠'], '没命中的词要说出来');
  assert.equal(r.hits[0].id, 'd1', '命中的照常返回');
});

test('limit 与游标：默认 8、最多 8，翻页不重不漏', () => {
  assert.equal(DEFAULT_FIND_CONFIG.defaultLimit, 8);
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, kind: 'diary', at: T0 + i, text: `测试 第${i}条` }));
  const p1 = findDocuments({ query: '测试', docs: many });
  assert.equal(p1.hits.length, 8);
  assert.equal(p1.remaining, 12);
  assert.ok(p1.nextCursor, '有下一页');
  const p2 = findDocuments({ query: '测试', docs: many, cursor: p1.nextCursor });
  assert.equal(p2.hits.length, 8);
  assert.equal(p2.remaining, 4);
  // 超上限请求被钳到 8
  assert.equal(findDocuments({ query: '测试', docs: many, limit: 99 }).hits.length, 8);
  // 游标编解码
  assert.equal(decodeCursor(encodeCursor(8)), 8);
  assert.equal(decodeCursor(''), 0);
  assert.equal(decodeCursor('垃圾'), 0);
});

test('kinds 与时间窗过滤', () => {
  const onlyDiary = findDocuments({ query: '他', docs, kinds: ['diary'] });
  assert.ok(onlyDiary.hits.every((h) => h.kind === 'diary'), '只查日记');
  const range = findDocuments({ query: '他', docs, from: T0 + DAY, to: T0 + 2 * DAY });
  assert.deepEqual(range.hits.map((h) => h.id), ['d2'], '时间左闭右开');
});

test('空查询 / 空文档 / 脏输入不炸', () => {
  assert.deepEqual(findDocuments({ query: '', docs }).hits, []);
  assert.deepEqual(findDocuments({ query: '电脑', docs: [] }).hits, []);
  const dirty = findDocuments({ query: '电脑', docs: [null, {}, { kind: 'diary', text: '' }] });
  assert.equal(dirty.hits.length, 0);
});
