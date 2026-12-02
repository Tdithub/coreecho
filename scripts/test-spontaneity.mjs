// 测试 src/spontaneity.js（灵性：联想跳跃 + 决策冲动，设计文稿 §22）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SPONTANEITY_VERSION,
  LEAP_PROB,
  IMPULSE_PROB,
  DEFAULT_SPONTANEITY,
  normalizeSpontaneityConfig,
  maybeLeap,
  maybeImpulse,
} from '../src/spontaneity.js';

/** 确定性 rng：按序列依次返回，取完循环最后一个（避免测试里出现随机）。 */
const seq = (...values) => {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
};

/** 记忆候选：默认 score 降序，相似度可指定。 */
const cand = (id, score, similarity) => ({ id, score, ...(similarity === undefined ? {} : { similarity }) });

/** 冲动候选：默认可接受。 */
const act = (id, score, acceptable = true) => ({ id, score, acceptable });

const ON = { enabled: true };

// ---------- 常量与配置 ----------

test('版本号与常量：LEAP_PROB=0.15 / IMPULSE_PROB=0.2', () => {
  assert.equal(SPONTANEITY_VERSION, 1);
  assert.equal(LEAP_PROB, 0.15);
  assert.equal(IMPULSE_PROB, 0.2);
});

test('DEFAULT_SPONTANEITY：默认关 + 参数齐全', () => {
  assert.equal(DEFAULT_SPONTANEITY.enabled, false);
  assert.equal(DEFAULT_SPONTANEITY.leapProb, 0.15);
  assert.equal(DEFAULT_SPONTANEITY.impulseProb, 0.2);
  assert.equal(DEFAULT_SPONTANEITY.leapMinRank, 3);
  assert.equal(DEFAULT_SPONTANEITY.leapMinDistance, 0.3);
  assert.equal(Object.isFrozen(DEFAULT_SPONTANEITY), true);
});

test('normalizeSpontaneityConfig({}) 回默认，enabled 默认 false', () => {
  const c = normalizeSpontaneityConfig({});
  assert.deepEqual(c, { ...DEFAULT_SPONTANEITY });
  const d = normalizeSpontaneityConfig();
  assert.equal(d.enabled, false);
  assert.equal(d.leapProb, 0.15);
});

test('normalizeSpontaneityConfig：prob 夹 [0,1]、坏值回默认、rank 整数 >=1', () => {
  assert.equal(normalizeSpontaneityConfig({ leapProb: 5 }).leapProb, 1);
  assert.equal(normalizeSpontaneityConfig({ leapProb: -1 }).leapProb, 0);
  assert.equal(normalizeSpontaneityConfig({ impulseProb: 2.5 }).impulseProb, 1);
  assert.equal(normalizeSpontaneityConfig({ leapProb: 'x' }).leapProb, 0.15);
  assert.equal(normalizeSpontaneityConfig({ impulseProb: NaN }).impulseProb, 0.2);

  assert.equal(normalizeSpontaneityConfig({ leapMinRank: 2 }).leapMinRank, 2);
  assert.equal(normalizeSpontaneityConfig({ leapMinRank: 2.7 }).leapMinRank, 3);
  assert.equal(normalizeSpontaneityConfig({ leapMinRank: 0 }).leapMinRank, 3); // 坏值回默认
  assert.equal(normalizeSpontaneityConfig({ leapMinRank: -4 }).leapMinRank, 3);
  assert.equal(normalizeSpontaneityConfig({ leapMinRank: 'abc' }).leapMinRank, 3);

  assert.equal(normalizeSpontaneityConfig({ leapMinDistance: 2 }).leapMinDistance, 1);
  assert.equal(normalizeSpontaneityConfig({ leapMinDistance: -1 }).leapMinDistance, 0);
  assert.equal(normalizeSpontaneityConfig({ leapMinDistance: null }).leapMinDistance, 0.3);

  // 只有显式 true 才开
  assert.equal(normalizeSpontaneityConfig({ enabled: 1 }).enabled, false);
  assert.equal(normalizeSpontaneityConfig({ enabled: 'true' }).enabled, false);
  assert.equal(normalizeSpontaneityConfig({ enabled: true }).enabled, true);
  // 不改入参
  const input = { leapProb: 0.9 };
  normalizeSpontaneityConfig(input);
  assert.equal(input.leapProb, 0.9);
});

// ---------- 机制一：联想跳跃 ----------

test('disabled：不触发、不抽随机数，但仍给审计（reason=disabled）', () => {
  const boom = () => { throw new Error('不该抽随机数'); };
  const { picked, audit } = maybeLeap([cand('a', 1), cand('b', 0.6), cand('c', 0.4), cand('d', 0.2)], { rng: boom });
  assert.equal(picked, null);
  assert.equal(audit.kind, 'leap');
  assert.equal(audit.fired, false);
  assert.equal(audit.reason, 'disabled');
  assert.equal(audit.pickedId, null);
  assert.equal(audit.prob, 0.15);
});

test('触发侧：rng=0.1 (<0.15) 跳到中低相似度带的记忆', () => {
  const candidates = [cand('top', 1.0), cand('b', 0.9), cand('c', 0.8), cand('far', 0.4)];
  const { picked, audit } = maybeLeap(candidates, { config: ON, rng: seq(0.1, 0) });
  assert.ok(picked, '应该跳');
  assert.equal(picked.id, 'far');       // 只有 far 过了 top-3 + 距离门槛
  assert.equal(audit.fired, true);
  assert.equal(audit.reason, 'leaped');
  assert.equal(audit.pickedId, 'far');
  assert.equal(audit.baselineId, 'top');
  assert.equal(audit.rank, 3);
  assert.deepEqual(audit.poolIds, ['far']);
  assert.ok(audit.distance >= 0.3);
});

test('不触发侧：rng=0.9 (>0.15) 走常规，返回 null', () => {
  const candidates = [cand('top', 1.0), cand('b', 0.9), cand('c', 0.8), cand('far', 0.4)];
  const { picked, audit } = maybeLeap(candidates, { config: ON, rng: seq(0.9) });
  assert.equal(picked, null);
  assert.equal(audit.fired, false);
  assert.equal(audit.reason, 'prob-miss');
  assert.equal(audit.pickedId, null);
  assert.equal(audit.roll, 0.9);
});

test('概率边界：roll 正好等于 leapProb(0.15) 不触发（严格小于才算）', () => {
  const candidates = [cand('top', 1.0), cand('b', 0.9), cand('c', 0.8), cand('far', 0.4)];
  const at = maybeLeap(candidates, { config: ON, rng: seq(LEAP_PROB) });
  assert.equal(at.picked, null);
  assert.equal(at.audit.fired, false);
  assert.equal(at.audit.reason, 'prob-miss');

  // 略小于就触发，钉住边界另一侧
  const below = maybeLeap(candidates, { config: ON, rng: seq(LEAP_PROB - 1e-6, 0) });
  assert.equal(below.audit.fired, true);
  assert.equal(below.picked.id, 'far');
});

test('没有合适跳跃目标 → 返回 null（候选太少）', () => {
  const { picked, audit } = maybeLeap([cand('a', 1.0), cand('b', 0.4)], { config: ON, rng: seq(0.01) });
  assert.equal(picked, null);
  assert.equal(audit.fired, false);
  assert.equal(audit.reason, 'no-target');
  assert.deepEqual(audit.poolIds, []);
});

test('没有合适跳跃目标 → 返回 null（top-N 之外都贴得太近）', () => {
  const candidates = [cand('a', 1.0), cand('b', 0.98), cand('c', 0.96), cand('d', 0.9)];
  const { picked, audit } = maybeLeap(candidates, { config: ON, rng: seq(0.01) });
  assert.equal(picked, null);
  assert.equal(audit.reason, 'no-target');
  assert.equal(audit.fired, false);
});

test('top-N 内的候选绝不成为跳跃目标；leapMinRank 可调', () => {
  const candidates = [cand('a', 1.0), cand('b', 0.7), cand('c', 0.6), cand('d', 0.5), cand('e', 0.2)];
  // 默认 rank=3：b/c 不许跳
  const strict = maybeLeap(candidates, { config: ON, rng: seq(0.01, 0.99) });
  assert.ok(['d', 'e'].includes(strict.picked.id), `不该跳到 b/c，实际 ${strict.picked.id}`);
  assert.equal(strict.audit.baselineId, 'a');
  // rank=1：除最高分外的都能跳
  const loose = maybeLeap(candidates, { config: { ...ON, leapMinRank: 1 }, rng: seq(0.01, 0) });
  assert.equal(loose.picked.id, 'b');
  assert.equal(loose.audit.rank, 1);
});

test('距离参照系：整列都有 similarity 时按 similarity 算距离', () => {
  const candidates = [
    cand('top', 9, 0.95), cand('b', 8, 0.9), cand('c', 7, 0.85), cand('far', 2, 0.3),
  ];
  const { picked, audit } = maybeLeap(candidates, { config: ON, rng: seq(0.01, 0) });
  assert.equal(picked.id, 'far');
  assert.equal(audit.distance, 0.65); // 0.95 − 0.3
});

test('空候选 / 非数组：安全返回 null，审计不炸', () => {
  for (const input of [[], null, undefined, 'nope', [null, 5, 'x']]) {
    const { picked, audit } = maybeLeap(input, { config: ON, rng: seq(0.01) });
    assert.equal(picked, null);
    assert.equal(audit.fired, false);
    assert.equal(typeof audit.reason, 'string');
    assert.ok(audit.reason.length > 0);
  }
});

test('audit 结构完整且非空：含 kind/prob/reason/alternatives，fired 与 pickedId 一致', () => {
  const candidates = [cand('top', 1.0), cand('b', 0.9), cand('c', 0.8), cand('d', 0.4)];
  for (const r of [0.01, 0.99]) {
    const { picked, audit } = maybeLeap(candidates, { config: ON, rng: seq(r, 0) });
    assert.equal(audit.kind, 'leap');
    assert.equal(audit.prob, 0.15);
    assert.equal(typeof audit.reason, 'string');
    assert.notEqual(audit.reason, '');
    assert.deepEqual(audit.alternatives, ['top', 'b', 'c', 'd']);
    assert.equal(audit.fired, (audit.pickedId !== null));
    assert.equal(audit.fired, picked !== null);
    if (picked) assert.equal(audit.pickedId, picked.id);
  }
});

// ---------- 机制二：决策冲动 ----------

test('impulse disabled：不触发，审计 reason=disabled', () => {
  const actions = [act('best', 1), act('ok', 0.5)];
  const { picked, audit } = maybeImpulse(actions);
  assert.equal(picked, null);
  assert.equal(audit.kind, 'impulse');
  assert.equal(audit.fired, false);
  assert.equal(audit.reason, 'disabled');
  assert.equal(audit.prob, 0.2);
  assert.deepEqual(audit.alternatives, ['best', 'ok']);
});

test('impulse 触发：rng=0.1 (<0.2) 选到可接受的非最优项', () => {
  const actions = [act('best', 1), act('mid', 0.6), act('low', 0.3)];
  const { picked, audit } = maybeImpulse(actions, { config: ON, rng: seq(0.1, 0.99) });
  assert.ok(picked);
  assert.notEqual(picked.id, 'best');
  assert.ok(['mid', 'low'].includes(picked.id));
  assert.equal(audit.fired, true);
  assert.equal(audit.reason, 'impulse');
  assert.equal(audit.pickedId, picked.id);
  assert.equal(audit.baselineId, 'best');
  assert.deepEqual(audit.poolIds, ['mid', 'low']);
});

test('impulse 不触发：rng=0.9 (>0.2)，返回 null', () => {
  const actions = [act('best', 1), act('mid', 0.6)];
  const { picked, audit } = maybeImpulse(actions, { config: ON, rng: seq(0.9) });
  assert.equal(picked, null);
  assert.equal(audit.fired, false);
  assert.equal(audit.reason, 'prob-miss');
});

test('impulse 概率边界：roll 正好等于 0.2 不触发', () => {
  const actions = [act('best', 1), act('mid', 0.6)];
  const at = maybeImpulse(actions, { config: ON, rng: seq(IMPULSE_PROB) });
  assert.equal(at.picked, null);
  assert.equal(at.audit.fired, false);
  assert.equal(at.audit.reason, 'prob-miss');
  const below = maybeImpulse(actions, { config: ON, rng: seq(IMPULSE_PROB - 1e-6, 0) });
  assert.equal(below.audit.fired, true);
});

test('impulse 只在存在「可接受的非最优项」时触发', () => {
  // 只有一条动作 → 没有次优可选，即便掷中也不冲动
  const single = maybeImpulse([act('only', 1)], { config: ON, rng: seq(0.01) });
  assert.equal(single.picked, null);
  assert.equal(single.audit.reason, 'no-target');
  assert.deepEqual(single.audit.poolIds, []);

  // 其余项都不可接受 → 同样不冲动（不拿不可接受的选项去冒险）
  const allBad = maybeImpulse([act('best', 1), act('bad1', 0.8, false), act('bad2', 0.5, false)], {
    config: ON, rng: seq(0.01),
  });
  assert.equal(allBad.picked, null);
  assert.equal(allBad.audit.reason, 'no-target');
  assert.equal(allBad.audit.fired, false);

  // 有一个可接受的非最优项 → 才可能冲动
  const ok = maybeImpulse([act('best', 1), act('bad', 0.9, false), act('ok', 0.4)], {
    config: ON, rng: seq(0.01, 0),
  });
  assert.equal(ok.picked.id, 'ok');
  assert.equal(ok.audit.fired, true);
});

test('impulse：acceptable 省略视为可接受；常规选择是第一个可接受项', () => {
  const actions = [
    { id: 'gated', score: 2, acceptable: false },
    { id: 'plain', score: 1.5 },          // 省略 acceptable → 可接受
    { id: 'other', score: 1 },
  ];
  const { picked, audit } = maybeImpulse(actions, { config: ON, rng: seq(0.01, 0) });
  assert.equal(audit.baselineId, 'plain');
  assert.equal(picked.id, 'other');
  assert.deepEqual(audit.poolIds, ['other']);
});

test('impulse audit 结构完整且非空：kind/prob/reason/alternatives + fired 与 pickedId 一致', () => {
  const actions = [act('best', 1), act('mid', 0.6)];
  for (const r of [0.01, 0.99]) {
    const { picked, audit } = maybeImpulse(actions, { config: ON, rng: seq(r, 0) });
    assert.equal(audit.kind, 'impulse');
    assert.equal(audit.prob, 0.2);
    assert.notEqual(audit.reason, '');
    assert.deepEqual(audit.alternatives, ['best', 'mid']);
    assert.equal(audit.fired, (audit.pickedId !== null));
    assert.equal(audit.fired, picked !== null);
  }
});

// ---------- 通用：坏 rng 与全量参数 ----------

test('rng 不是函数 / 抛错 / 返回 NaN：安全降级为不触发', () => {
  // 注意：显式传 undefined 会命中默认参数 Math.random（按签名本该如此），所以这里只测坏值。
  const candidates = [cand('a', 1.0), cand('b', 0.9), cand('c', 0.8), cand('d', 0.1)];
  for (const rng of [null, 'nope', 42, {}, () => { throw new Error('boom'); }, () => NaN, () => Infinity]) {
    const { picked, audit } = maybeLeap(candidates, { config: ON, rng });
    assert.equal(picked, null);
    assert.equal(audit.fired, false);
    assert.equal(audit.reason, 'prob-miss');
  }
  // 不传 rng → 默认 Math.random，只要求不抛错、审计仍然完整
  const def = maybeLeap(candidates, { config: ON });
  assert.equal(def.audit.kind, 'leap');
  assert.equal(def.audit.fired, def.picked !== null);
});

test('自定义概率：leapProb=1 时必跳，=0 时永不跳', () => {
  const candidates = [cand('a', 1.0), cand('b', 0.9), cand('c', 0.8), cand('d', 0.1)];
  const always = maybeLeap(candidates, { config: { enabled: true, leapProb: 1 }, rng: seq(0.5, 0) });
  assert.equal(always.audit.fired, true);
  const never = maybeLeap(candidates, { config: { enabled: true, leapProb: 0 }, rng: seq(0) });
  assert.equal(never.audit.fired, false);
  assert.equal(never.audit.reason, 'prob-miss');
});

// ---------- [localpatch:v22-alignment] §32 自发回想 ----------

import { SPONT_PROB, SPONT_MOOD_GAIN, SPONT_CTX_GAIN, spontaneousRecall } from '../src/spontaneity.js';

const mem = (id, weight, extra = {}) => ({ id, weight, ...extra });

test('§32 常量：SPONT_PROB=0.2 / MOOD_GAIN=2.0 / CTX_GAIN=1.0，DEFAULT 里三参数齐全', () => {
  assert.equal(SPONT_PROB, 0.2);
  assert.equal(SPONT_MOOD_GAIN, 2.0);
  assert.equal(SPONT_CTX_GAIN, 1.0);
  assert.equal(DEFAULT_SPONTANEITY.spontProb, 0.2);
  assert.equal(DEFAULT_SPONTANEITY.spontMoodGain, 2.0);
  assert.equal(DEFAULT_SPONTANEITY.spontCtxGain, 1.0);
});

test('§32 normalize：spontProb 夹 [0,1]、增益拒负、坏值回默认', () => {
  const c = normalizeSpontaneityConfig({ enabled: true, spontProb: 5, spontMoodGain: -1, spontCtxGain: 3 });
  assert.equal(c.spontProb, 1);
  assert.equal(c.spontMoodGain, 0);
  assert.equal(c.spontCtxGain, 3);
  const d = normalizeSpontaneityConfig({ enabled: true, spontProb: 'nope' });
  assert.equal(d.spontProb, 0.2);
});

test('§32 默认关：有候选也不触发，但产出 shadow 审计且不抽随机数', () => {
  const rollSpy = { n: 0 };
  const rng = () => { rollSpy.n += 1; return 0; };
  const { picked, audit } = spontaneousRecall([mem('a', 2)], { config: { enabled: false }, rng });
  assert.equal(picked, null);
  assert.equal(audit.reason, 'disabled');
  assert.equal(rollSpy.n, 0);
});

test('§32 池空：reason=no-candidates', () => {
  const { picked, audit } = spontaneousRecall([], { config: { enabled: true }, rng: seq(0) });
  assert.equal(picked, null);
  assert.equal(audit.reason, 'no-candidates');
});

test('§32 触发概率 ∝ (1+心境强度)：平静时 0.2 常漏，激动时必中', () => {
  const pool = [mem('a', 1), mem('b', 1)];
  // 平静（moodStrength=0 → prob=0.2）：roll=0.5 应漏
  const miss = spontaneousRecall(pool, { config: { enabled: true }, rng: seq(0.5, 0) });
  assert.equal(miss.audit.fired, false);
  assert.equal(miss.audit.reason, 'prob-miss');
  assert.equal(miss.audit.prob, 0.2);
  // 激动正心境（Vcp=1 → prob=min(1, 0.2*2)=0.4）：roll=0.3 应中
  const hit = spontaneousRecall(pool, {
    mood: { Vcp: 1, Vcn: 0 },
    config: { enabled: true },
    rng: seq(0.3, 0, 0),
  });
  assert.equal(hit.audit.fired, true);
  assert.equal(hit.audit.prob, 0.4);
  assert.equal(hit.audit.reason, 'recalled');
});

test('§32 心境滤镜：开心时好事先冒、低落时负面闯入（相对加成，非绝对压制）', () => {
  const pool = [
    mem('gift', 1, { vp: 0.9, vn: 0 }),   // 惊喜礼物（正）
    mem('loss', 1, { vp: 0, vn: 0.9 }),   // 失恋（负）
    mem('walk', 1, { vp: 0.1, vn: 0 }),   // 散步（近中性）
  ];
  const cfg = { enabled: true, spontProb: 1 };
  // py 的 cong = rvp*Vcp + rvn*Vcn 两项都非负 → 心境只会「放大匹配的那一类」，
  // 不会把不匹配的压成 0。所以这里断言的是相对权重，不是绝对胜出。
  const happy = spontaneousRecall(pool, { config: cfg, mood: { Vcp: 1, Vcn: 0 }, rng: seq(0.9, 0.01) });
  const wHappy = happy.audit.weights;
  assert.equal(wHappy[0], 2.8);          // gift: 1+2*1*0.9
  assert.equal(wHappy[1], 1);            // loss: cong=0 → 原样
  assert.ok(wHappy[0] > wHappy[1], '开心时正面记忆的权重必须高于负面');
  const sad = spontaneousRecall(pool, { config: cfg, mood: { Vcp: 0, Vcn: 1 }, rng: seq(0.9, 0.01) });
  const wSad = sad.audit.weights;
  assert.equal(wSad[1], 2.8);
  assert.equal(wSad[0], 1);
  assert.ok(wSad[1] > wSad[0], '低落时负面记忆的权重必须高于正面');
  const calm = spontaneousRecall(pool, { config: cfg, mood: { Vcp: 0, Vcn: 0 }, rng: seq(0.5, 0) });
  assert.deepEqual(calm.audit.weights, [1, 1, 1]);
  assert.equal(calm.audit.moodStrength, 0);
});

test('§32 不变式②：权重永不为负；全零时 reason=zero-weight、返回 null，不硬塞最后一条', () => {
  const extreme = spontaneousRecall(
    [mem('a', 1, { vp: 0, vn: 1 }), mem('b', 1, { vp: 1, vn: 0 })],
    { config: { enabled: true, spontProb: 1, spontMoodGain: 2 }, mood: { Vcp: 1, Vcn: 1 }, rng: seq(0.9, 0.5) },
  );
  assert.ok(extreme.audit.weights.every((w) => w >= 0), '权重必须非负');
  const zero = spontaneousRecall([mem('z1', 0), mem('z2', 0)], {
    config: { enabled: true, spontProb: 1 }, rng: seq(0.1, 0.5),
  });
  assert.equal(zero.picked, null);
  assert.equal(zero.audit.reason, 'zero-weight');
});

test('§32 语境滤镜：ctxGain 放大贴语境的候选（ctxSimOf 注入）', () => {
  const pool = [mem('a', 1), mem('b', 1)];
  const { picked } = spontaneousRecall(pool, {
    config: { enabled: true, spontProb: 1, spontCtxGain: 1 },
    rng: seq(0.9, 0.9, 0),
    ctxSimOf: (m) => (m.id === 'b' ? 1 : -1),
  });
  assert.equal(picked.id, 'b');
});

test('§32 审计齐全：weights 长度=池大小、alternatives=id 列表、rank 指向被抽中者', () => {
  const pool = [mem('x', 2), mem('y', 1)];
  const { picked, audit } = spontaneousRecall(pool, { config: { enabled: true, spontProb: 1 }, rng: seq(0.9, 0.99) });
  assert.equal(audit.kind, 'spontaneous');
  assert.deepEqual(audit.alternatives, ['x', 'y']);
  assert.equal(audit.weights.length, 2);
  assert.equal(audit.pickedId, picked.id);
  assert.ok(Number.isFinite(audit.rank));
});
