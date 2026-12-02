/**
 * test-recharge.mjs —— 检索回冲（§4.3）接线单测。
 *
 * 纯函数 rechargeWeight 本身在 test-forgetting-curve.mjs 里测过，这里测的是**接线**：
 *   1. recharge 进 normalize 白名单（默认关，漏加会被吞）；
 *   2. touchMemories 命中时按「忘得越多回冲越猛」回冲 weight；
 *   3. 默认关时命中不改 weight（可见行为变化交给开关）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMemoryCardConfig, touchMemories } from '../src/memory-card.js';

const rec = (id, text, weight) => ({
  id, title: id, text, weight, clarity: 'clear',
  lastReviewedAt: '', recallCount: 0, suppression: 0, confidence: 0.9, reviewStage: 0,
});

test('recharge 进白名单：默认关、数值钳制', () => {
  const d = normalizeMemoryCardConfig({}).emotionWeight.recharge;
  assert.equal(d.enabled, false);
  assert.equal(d.r, 0.2);

  const on = normalizeMemoryCardConfig({ emotionWeight: { recharge: { enabled: true, r: 0.5 } } }).emotionWeight.recharge;
  assert.equal(on.enabled, true);
  assert.equal(on.r, 0.5);

  assert.equal(normalizeMemoryCardConfig({ emotionWeight: { recharge: { r: 99 } } }).emotionWeight.recharge.r, 1);
  assert.equal(normalizeMemoryCardConfig({ emotionWeight: { recharge: { r: -1 } } }).emotionWeight.recharge.r, 0);
});

test('触到命中：忘得越多回冲越猛（§4.3 的 (1−W/W_MAX)）', () => {
  const card = { records: [rec('a', 'basketball skill', 1), rec('b', 'basketball game', 9)] };
  const cfg = { emotionWeight: { recharge: { enabled: true, r: 0.2 } } };
  const touched = touchMemories(card, 'tell me about basketball', Date.now(), cfg);
  assert.equal(touched, 2);
  // A: 1 + 0.2*(1−1/10) = 1.18（回冲 0.18）
  // B: 9 + 0.2*(1−9/10) = 9.02（回冲 0.02）
  const [a, b] = card.records;
  assert.equal(a.weight, 1.18);
  assert.equal(b.weight, 9.02);
  assert.ok((a.weight - 1) > (b.weight - 9), '低 W 的回冲量应大于高 W');
});

test('默认关：命中不改 weight（recharge 缺省不生效）', () => {
  const card = { records: [rec('a', 'basketball skill', 1), rec('b', 'basketball game', 9)] };
  touchMemories(card, 'tell me about basketball', Date.now(), {});
  assert.equal(card.records[0].weight, 1);
  assert.equal(card.records[1].weight, 9);
});

test('封顶：接近上限的回冲不越 W_MAX、也不下降', () => {
  const card = { records: [rec('a', 'basketball skill', 9.99)] };
  const cfg = { emotionWeight: { recharge: { enabled: true, r: 0.2 } } };
  touchMemories(card, 'tell me about basketball', Date.now(), cfg);
  // 9.99 的回冲量 0.2·(1−9.99/10)=0.0002 < round 精度 0.001，round 后原地不动——
  // 所以这里只断言「不越界、不下降」，不要求严格 >9.99。
  assert.ok(card.records[0].weight <= 10, `不该越过 W_MAX，实际 ${card.records[0].weight}`);
  assert.ok(card.records[0].weight >= 9.99, `回冲不应让 weight 下降，实际 ${card.records[0].weight}`);
});