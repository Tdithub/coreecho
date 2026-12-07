/**
 * test-forgetting-shadow.mjs —— 遗忘曲线「观察档」的单测
 *
 * 用户 2026-11-22 拍板 A：θ1/θ2 保持文档原值（0.1/0.05，0–10 刻度）。
 * 观察档的职责：每天算一次「假如开了会怎样」，**一个字段都不写**，
 * 只把聚合数字交给宿主落一行 forgetting-shadow.jsonl。
 *
 * 覆盖：显式关 / 只算不写 / 一天一次 / enabled 优先 / 永久记忆计数 / 不改入参。
 * 2026-12-01 用户 m07496「w接管」后 enabled 默认开：观察档场景必须显式写 enabled:false，
 * 否则真实衰减优先跑（enabled 优先于 shadow 的语义没变，变的是缺省值）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyCard, refreshForgetting } from '../src/memory-card.js';
import { DEFAULT_FORGETTING_CONFIG, normalizeForgettingConfig } from '../src/forgetting-curve.js';

const NOW = Date.parse('2026-11-22T02:00:00.000Z');
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString();

function cardOf(records) {
  const card = createEmptyCard(NOW);
  card.records = records.map((r, i) => ({
    id: `mem_${i}`,
    text: `第 ${i} 条`,
    title: `第 ${i} 条`,
    createdAt: iso(NOW - 200 * DAY),
    weightAt: iso(NOW - 200 * DAY),
    lastSeenAt: iso(NOW - 200 * DAY),
    weight: 1.37,
    eIntensity: 0,
    eLabel: '中性',
    fadeStreak: 0,
    forgetState: 'active',
    clarity: 'vivid',
    ...r,
  }));
  return card;
}

test('配置：shadow 默认关、只认 true；enabled 2026-12-01 起默认开', () => {
  assert.equal(DEFAULT_FORGETTING_CONFIG.shadow, false);
  assert.equal(normalizeForgettingConfig({}).shadow, false);
  assert.equal(normalizeForgettingConfig({ shadow: true }).shadow, true);
  assert.equal(normalizeForgettingConfig({ shadow: 'true' }).shadow, false);
  assert.equal(normalizeForgettingConfig({ shadow: true }).enabled, true, '接管后缺省即开');
  assert.equal(normalizeForgettingConfig({ shadow: true, enabled: false }).enabled, false, '显式 false 才关');
  assert.equal(normalizeForgettingConfig({ shadow: true, enabled: true }).enabled, true);
});

test('显式关：返回全 0、不写日戳', () => {
  const card = cardOf([{}]);
  const out = refreshForgetting(card, { forgetting: { enabled: false } }, NOW);
  assert.deepEqual(out, { changed: 0, decayed: 0, fading: 0, forgotten: 0, shadow: false });
  assert.equal(card.lastForgetShadowDate, '');
  assert.equal(card.lastForgetDate, '');
});

test('观察档：只算不写，记录字段一个都不动', () => {
  const card = cardOf([{}, {}, { pinned: true, weight: 8 }, { importance: 90, weight: 5 }]);
  const before = JSON.stringify(card);
  const out = refreshForgetting(card, { forgetting: { enabled: false, shadow: true } }, NOW);
  assert.equal(out.shadow, true);
  assert.equal(out.changed, 0);
  assert.equal(card.lastForgetDate, '', '观察档不许占 enabled 的日戳');
  const after = JSON.parse(JSON.stringify(card));
  const reloaded = JSON.parse(before);
  assert.deepEqual(after.records, reloaded.records, '记录不许被改');
  assert.equal(after.lastForgetShadowDate, '2026-11-22', '观察档自己记日戳');
});

test('观察档：给出 would 聚合（衰减条数/保留率/永久条数/样例无正文）', () => {
  const card = cardOf([
    { weight: 1.37 },
    { weight: 0.15, importance: 90 }, // 永久残底：不该跌破 0.2
    { weight: 0.05, anchor: true },   // 已低于地板：不抬升
  ]);
  const out = refreshForgetting(card, { forgetting: { enabled: false, shadow: true } }, NOW);
  const w = out.would;
  assert.equal(w.records, 3);
  assert.equal(typeof w.retained, 'number');
  assert.ok(w.retained > 0 && w.retained < 1, `200 天后应有衰减：${w.retained}`);
  assert.equal(w.permanent, 2);
  assert.ok(w.decayed >= 1);
  assert.ok(w.minWeight >= 0);
  assert.ok(Array.isArray(w.samples));
  for (const s of w.samples) {
    assert.equal(Object.hasOwn(s, 'text'), false, '样例不许带正文');
    assert.ok(String(s.id).startsWith('mem_'));
  }
});

test('观察档：同一天第二次调用跳过（skipped），不再重复记', () => {
  const card = cardOf([{}]);
  const first = refreshForgetting(card, { forgetting: { enabled: false, shadow: true } }, NOW);
  assert.equal(first.skipped, false);
  const second = refreshForgetting(card, { forgetting: { enabled: false, shadow: true } }, NOW + 3600_000);
  assert.equal(second.skipped, true);
  assert.equal(second.shadow, true);
  const tomorrow = refreshForgetting(card, { forgetting: { enabled: false, shadow: true } }, NOW + DAY);
  assert.equal(tomorrow.skipped, false);
});

test('enabled 优先于 shadow：真开时走真实衰减、不写观察日戳', () => {
  const card = cardOf([{ weight: 1.37 }]);
  const out = refreshForgetting(card, { forgetting: { enabled: true, shadow: true } }, NOW);
  assert.equal(out.shadow, false, 'enabled 时不该被当成观察档');
  assert.equal(card.lastForgetDate, '2026-11-22');
  assert.equal(card.lastForgetShadowDate, '');
  assert.ok(card.records[0].weight < 1.37, '真开时要写 W');
});

test('真开：永久记忆不跌破残底、普通记录继续走曲线', () => {
  const card = cardOf([
    { weight: 1.37, importance: 90 },
    { weight: 0.6 },
  ]);
  refreshForgetting(card, { forgetting: { enabled: true } }, NOW);
  // 一年（365 次一天一跑）后：永久记忆留在残底以上，普通记录继续掉
  let t = NOW;
  for (let i = 0; i < 365; i += 1) {
    t += DAY;
    refreshForgetting({ ...card, lastForgetDate: '' }, { forgetting: { enabled: true } }, t);
  }
  // [localpatch:long-term-decay] 2026-12-07：永久记忆改比例地板 permanentFloor（默认 0.12）——
  // 「可以淡，永远不会被遗忘」。旧断言写死 0.2（绝对地板），与新契约不符。
  assert.ok(card.records[0].weight >= 0.12 - 1e-9, `永久记忆不该跌破 permanentFloor(0.12)：${card.records[0].weight}`);
  assert.ok(card.records[1].weight < 0.6, `普通记录应继续衰减：${card.records[1].weight}`);
});