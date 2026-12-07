#!/usr/bin/env node
// 断言 `scripts/backfill-satiation.mjs` 的回填语义（纯函数 `backfillSatiation`，不碰真机数据）。
//
// 重点钉住五件事：
//   ① 只看「比它早」的记录（不能拿未来数据算过去）；
//   ② 只看同 eLabel 且落在 sameWindowH 窗口内的；
//   ③ 已有 satiationScale 的记录一律跳过（幂等，跑两次结果一样）；
//   ④ 缺 eLabel / weight≤0 的记录不补（补了也没意义）；
//   ⑤ 没历史时因子必须是 1（而不是地板）。

import assert from 'node:assert/strict';

import { backfillSatiation } from './backfill-satiation.mjs';
import { satiationFactor, SATIATION_FLOOR } from '../core/weight-effects.js';

const ISO = (hAgo, base = Date.parse('2026-12-07T00:00:00Z')) => new Date(base - hAgo * 3600 * 1000).toISOString();
const rec = (id, hAgo, eLabel, extra = {}) => ({ id, createdAt: ISO(hAgo), eLabel, weight: 1, ...extra });

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

check('没有历史的记录补成 1（不是地板）', () => {
  const card = { records: [rec('a', 0, '中性')] };
  const stat = backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(stat.filled, 1);
  assert.equal(card.records[0].satiationScale, 1);
});

check('24h 内 1 条同标签 → 等于 satiationFactor(1)', () => {
  const card = { records: [rec('a', 2, '中性'), rec('b', 1, '中性')] };
  backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(card.records[1].satiationScale, satiationFactor(1, 0.5, SATIATION_FLOOR));
  assert.ok(card.records[1].satiationScale < 1, '有历史就应该打折');
});

check('窗口外（26h 前）不计', () => {
  const card = { records: [rec('a', 26, '中性'), rec('b', 1, '中性')] };
  backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(card.records[1].satiationScale, 1);
});

check('边界语义：正好 24h 算窗内（闭区间，含端点）', () => {
  const card = { records: [rec('a', 25, '中性'), rec('b', 1, '中性')] };
  backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(card.records[1].satiationScale, satiationFactor(1, 0.5, SATIATION_FLOOR));
});

check('不同 eLabel 不计', () => {
  const card = { records: [rec('a', 2, '正面'), rec('b', 1, '负面')] };
  backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(card.records[1].satiationScale, 1);
});

check('只看比它早的记录：未来的同标签记录不影响更早那条', () => {
  const card = { records: [rec('early', 10, '中性'), rec('late', 1, '中性')] };
  backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(card.records[0].satiationScale, 1, '早期记录当时还没见过同类');
  assert.ok(card.records[1].satiationScale < 1, '晚的那条才该打折');
});

check('已有 satiationScale 一律跳过（幂等）', () => {
  const card = { records: [rec('a', 2, '中性'), rec('b', 1, '中性', { satiationScale: 0.9 })] };
  const first = backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(card.records[1].satiationScale, 0.9, '不得覆盖已有值');
  const second = backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(second.filled, 0, '第二遍不该再补任何记录');
  assert.equal(first.skippedExisting, 1);
});

check('缺 eLabel / weight≤0 不补', () => {
  const card = { records: [{ id: 'x', createdAt: ISO(1), weight: 1 }, { id: 'y', createdAt: ISO(2), eLabel: '中性', weight: 0 }] };
  const stat = backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(stat.filled, 0);
  assert.equal(stat.skippedNoLabel, 1);
  assert.equal(stat.skippedNoWeight, 1);
});

check('跑两次结果完全一致（同一批记录）', () => {
  const build = () => ({
    records: [
      rec('a', 30, '愉悦'),
      rec('b', 29, '愉悦'),
      rec('c', 28, '愉悦'),
      rec('d', 27, '平静'),
      rec('e', 26, '愉悦'),
    ],
  });
  const one = build();
  const two = build();
  backfillSatiation(one, { eta: 0.5, sameWindowH: 24 });
  backfillSatiation(two, { eta: 0.5, sameWindowH: 24 });
  assert.deepEqual(one.records.map((r) => r.satiationScale), two.records.map((r) => r.satiationScale));
});

check('统计口径：filled + skipped 加起来等于总数', () => {
  const card = { records: [rec('a', 2, '中性'), rec('b', 1, '中性'), rec('c', 1, '中性', { satiationScale: 0.5 })] };
  const stat = backfillSatiation(card, { eta: 0.5, sameWindowH: 24 });
  assert.equal(stat.filled + stat.skippedExisting + stat.skippedNoLabel + stat.skippedNoWeight, stat.total);
});

console.log(`\n[test-backfill-satiation] ${passed}/${passed} 通过`);

check('days 口径：同一天的多条只算一天 → 打折更轻（因子 >= 条数口径）', () => {
  const base = Date.parse('2026-12-07T00:00:00Z');
  const mk = (id, h) => ({ id, eLabel: '中性', weight: 1, createdAt: new Date(base - h * 3600 * 1000).toISOString() });
  const cardCount = { records: [mk('a', 1), mk('b', 2), mk('c', 3), mk('d', 26)] };
  const cardDays = { records: [mk('a', 1), mk('b', 2), mk('c', 3), mk('d', 26)] };
  const s1 = backfillSatiation(cardCount, { eta: 0.5, mode: 'count', sameWindowH: 24 });
  const s2 = backfillSatiation(cardDays, { eta: 0.5, mode: 'days', sameWindowDays: 30 });
  assert.equal(s1.filled, 4);
  assert.equal(s2.filled, 4);
  const byCount = cardCount.records[2].satiationScale;   // 3h 前那条：条数口径见过 2 条
  const byDays = cardDays.records[2].satiationScale;     // 按天口径：同一天只算 1 天
  assert.ok(byDays >= byCount, '按天 ' + byDays + ' 应 >= 按条数 ' + byCount);
  assert.equal(s2.mode, 'days', '统计里要带回口径，便于核对');
});

check('--reset：口径切换时已有的值也能重算', () => {
  const base = Date.parse('2026-12-07T00:00:00Z');
  const mk = (id, h) => ({ id, eLabel: '中性', weight: 1, satiationScale: 0.4, createdAt: new Date(base - h * 3600 * 1000).toISOString() });
  const keep = { records: [mk('a', 1), mk('b', 2)] };
  const k = backfillSatiation(keep, { eta: 0.5, mode: 'days', sameWindowDays: 30 });
  assert.equal(k.filled, 0, '默认不覆盖已有值');
  assert.equal(k.skippedExisting, 2);
  const reset = { records: [mk('a', 1), mk('b', 2)] };
  const r = backfillSatiation(reset, { eta: 0.5, mode: 'days', sameWindowDays: 30, reset: true });
  assert.equal(r.filled, 2, '--reset 时全量重算');
});

console.log(`\n[test-backfill-satiation] ${passed}/${passed} 通过`);
