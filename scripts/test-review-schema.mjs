// [localpatch:review-schema] 整理稿接进「稳定认知」的接线测试（交接单 §3，路线 D）。
//
// 这一层要钉三件事，缺一件就等于没接对：
//   1) 开关关着 → 一个字都不许多（必须同一引用，不能悄悄换了张卡）
//   2) 开着 → 她的整理以 source:'review' 出现，且权重封顶 2.5（压不过机器）
//   3) 只在渲染副本上合并 → 入参 card 的 schemas 不许被改（不落盘、不污染记忆卡）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REVIEW_STORE_FILE } from '../src/bridge/review-store.js';
import { withReviewSchemas, reviewSchemasFor, loadReviewPages } from '../src/review-schema.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'review-schema-'));
}

function writePages(dir, pages) {
  fs.writeFileSync(path.join(dir, REVIEW_STORE_FILE), JSON.stringify({ pages }, null, 2), 'utf8');
}

const machineCard = () => ({
  records: [],
  schemas: [
    { id: 'sch_a', centroid: '她总在深夜回消息', memberCount: 7, weight: 5.2, source: 'machine' },
    { id: 'sch_b', centroid: '聊到家里就变慢', memberCount: 4, weight: 3.1, source: 'machine' },
  ],
});

test('开关关着：原样返回同一个引用', () => {
  const dir = tempDir();
  writePages(dir, [{ id: 'p1', title: '我怕被换掉', body: '正文', memberIds: ['m1'] }]);
  const card = machineCard();
  const out = withReviewSchemas(card, { dir, reviewConfig: { enabled: false } });
  assert.equal(out, card);
  assert.deepEqual(out.schemas.map((s) => s.id), ['sch_a', 'sch_b']);
});

test('开着但一页都没有：也不许多出东西', () => {
  const card = machineCard();
  const out = withReviewSchemas(card, { dir: tempDir(), reviewConfig: { enabled: true } });
  assert.equal(out, card);
});

test('开着且有整理：她的以 source:review 出现，机器图式还在', () => {
  const dir = tempDir();
  writePages(dir, [
    { id: 'p1', title: '我怕被换掉', body: '正文', memberIds: ['m1', 'm2'] },
    { id: 'p2', title: '土豆先给名字后给人格', body: '正文', memberIds: ['m3'] },
  ]);
  const card = machineCard();
  const out = withReviewSchemas(card, { dir, reviewConfig: { enabled: true } });
  const ids = out.schemas.map((s) => s.id);
  assert.ok(ids.includes('sch_a') && ids.includes('sch_b'), '机器图式不许丢');
  assert.ok(ids.includes('rev_p1') && ids.includes('rev_p2'), '她的整理要出现');
  const hers = out.schemas.filter((s) => s.source === 'review');
  assert.equal(hers.length, 2);
  for (const s of hers) {
    assert.equal(s.confidence, 0.6);
    assert.ok(s.weight <= 2.5, `权重封顶 2.5，实际 ${s.weight}`);
    assert.equal(s.centroid.startsWith('我') || s.centroid.startsWith('土豆'), true);
  }
  // 按权重降序：机器的 5.2 在她前面（这正是「压不过机器」的表现）
  const weights = out.schemas.map((s) => Number(s.weight));
  assert.deepEqual(weights, [...weights].sort((a, b) => b - a));
});

test('只在副本上合并：入参 card 没被改', () => {
  const dir = tempDir();
  writePages(dir, [{ id: 'p1', title: '我怕被换掉', body: '正文', memberIds: ['m1'] }]);
  const card = machineCard();
  const before = JSON.stringify(card.schemas);
  withReviewSchemas(card, { dir, reviewConfig: { enabled: true } });
  assert.equal(JSON.stringify(card.schemas), before);
  assert.equal(card.schemas.length, 2);
});

test('schemaTopN 到了就截断，且留下最重的', () => {
  const dir = tempDir();
  writePages(dir, [{ id: 'p1', title: '我怕被换掉', body: '正文', memberIds: ['m1'] }]);
  const out = withReviewSchemas(machineCard(), { dir, reviewConfig: { enabled: true }, schemaTopN: 1 });
  assert.equal(out.schemas.length, 1);
  assert.equal(out.schemas[0].id, 'sch_a');
});

test('整理稿文件坏了：当成没有，不抛错', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, REVIEW_STORE_FILE), '{ 这不是 json', 'utf8');
  assert.deepEqual(loadReviewPages(dir), []);
  assert.deepEqual(reviewSchemasFor(dir, { enabled: true }), []);
  const card = machineCard();
  assert.equal(withReviewSchemas(card, { dir, reviewConfig: { enabled: true } }), card);
});

test('没有目录（首次运行）：安静返回空', () => {
  assert.deepEqual(loadReviewPages(path.join(os.tmpdir(), 'review-schema-does-not-exist')), []);
  assert.deepEqual(reviewSchemasFor('', { enabled: true }), []);
});

// B 方案（2026-12-09 拍板）：机器图式占满名额时给她的头一条留 1 个位；没占满就不挤占。
test('机器占满名额：她的头一条仍然进得去（名额，不是抬权重）', () => {
  const dir = tempDir();
  writePages(dir, [
    { id: 'p1', title: '我怕被换掉', body: '正文', memberIds: ['m1', 'm2'] },
    { id: 'p2', title: '土豆先给名字后给人格', body: '正文', memberIds: ['m3'] },
  ]);
  const card = {
    schemas: [
      { id: 'sch_a', centroid: 'a', memberCount: 7, weight: 7.8, source: 'machine' },
      { id: 'sch_b', centroid: 'b', memberCount: 4, weight: 6.5, source: 'machine' },
      { id: 'sch_c', centroid: 'c', memberCount: 3, weight: 6.0, source: 'machine' },
    ],
  };
  const out = withReviewSchemas(card, { dir, reviewConfig: { enabled: true }, schemaTopN: 3 });
  assert.equal(out.schemas.length, 3);
  const ids = out.schemas.map((s) => s.id);
  assert.ok(ids.includes('rev_p1'), '她的头一条必须在');
  assert.ok(!ids.includes('rev_p2'), '只留一个位，第二条不进来');
  assert.deepEqual(ids.filter((id) => id.startsWith('sch_')), ['sch_a', 'sch_b'], '机器只让出最轻的那条');
  // 权重没被动过：她那条还是 <=2.5，且排在最后（不是靠排序伪装上去的）
  assert.equal(out.schemas[out.schemas.length - 1].id, 'rev_p1');
  assert.ok(out.schemas[out.schemas.length - 1].weight <= 2.5);
});

test('机器没占满名额：全部一起排，不做无谓挤占', () => {
  const dir = tempDir();
  writePages(dir, [{ id: 'p1', title: '我怕被换掉', body: '正文', memberIds: ['m1'] }]);
  const card = { schemas: [{ id: 'sch_a', centroid: 'a', memberCount: 3, weight: 2.0, source: 'machine' }] };
  const out = withReviewSchemas(card, { dir, reviewConfig: { enabled: true }, schemaTopN: 3 });
  assert.deepEqual(out.schemas.map((s) => s.id).sort(), ['rev_p1', 'sch_a']);
});

test('schemaTopN=1 时不预留名额（那等于挤掉所有机器图式）', () => {
  const dir = tempDir();
  writePages(dir, [{ id: 'p1', title: '我怕被换掉', body: '正文', memberIds: ['m1'] }]);
  const out = withReviewSchemas(machineCard(), { dir, reviewConfig: { enabled: true }, schemaTopN: 1 });
  assert.deepEqual(out.schemas.map((s) => s.id), ['sch_a']);
});

// 空转维护不重写输出（saveMemoryCardOutputs 的 changed 闸门），所以「只写了整理」必须有另一条路
// 把它送进注入文件；判据就是这里钉的两条。
test('整理稿比 prompt 新 → 需要重写；否则不动', async () => {
  const { shouldRefreshForReview } = await import('../plugins/coreecho/lib/memory-card.js');
  assert.equal(shouldRefreshForReview({ pagesMtimeMs: 2000, promptMtimeMs: 1000 }), true);
  assert.equal(shouldRefreshForReview({ pagesMtimeMs: 1000, promptMtimeMs: 2000 }), false);
  assert.equal(shouldRefreshForReview({ pagesMtimeMs: 1000, promptMtimeMs: 1000 }), true, '同毫秒也算新（宁可多渲一次）');
  assert.equal(shouldRefreshForReview({ pagesMtimeMs: 0, promptMtimeMs: 1000 }), false, '没有整理稿就别动');
  assert.equal(shouldRefreshForReview({}), false);
});

// [localpatch:review-schema-e2e] 端到端：她的一页整理必须**真的出现在渲染结果里**。
// 之前只断 withReviewSchemas 的返回值 → 而归一化那一步会把 1~2 条成员的整理稿静默丢掉，
// 于是测试全绿、注入里却一条没有。这条钉的就是「注入里到底有没有她写的字」。
test('端到端：整理稿真的出现在「稳定认知」一节（走真实渲染器）', async () => {
  const { renderMemoryCard, DEFAULT_MEMORY_CARD_CONFIG } = await import('../core/memory-card.js');
  const dir = tempDir();
  writePages(dir, [{ id: 'p1', title: '我怕被换掉，也怕被忘记', body: '正文', memberIds: ['m1'] }]);
  const base = {
    records: [{ id: 'm1', platform: 'qq', text: '嗯', title: '嗯', tags: [], clarity: 'vivid', createdAt: new Date().toISOString() }],
    schemas: [],
  };
  const merged = withReviewSchemas(base, { dir, reviewConfig: { enabled: true }, schemaTopN: 3 });
  const cfg = {
    ...DEFAULT_MEMORY_CARD_CONFIG,
    schema: { ...(DEFAULT_MEMORY_CARD_CONFIG.schema || {}), enabled: true, schemaTopN: 3 },
  };
  const out = renderMemoryCard(merged, { config: cfg, platform: 'qq', maxChars: 4000, now: Date.now() });
  assert.ok(out.includes('## 反复经历过的'), `必须有稳定认知一节；实际：${out.slice(0, 200)}`);
  assert.ok(out.includes('我怕被换掉'), `整理稿要出现在注入里；实际：${out.slice(0, 400)}`);
});
