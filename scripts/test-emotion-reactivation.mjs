/**
 * [localpatch:emotion-reactivation] 设计稿 v24 回想闭环第④步「情绪再激活」的回归。
 *
 * 设计稿原文（系统规格/emotion_memory_system.py:1776-1781）：
 *   src = relevant or picked
 *   rvp = mean(m.Vp for m in src); rvn = mean(m.Vn for m in src)
 *   new_V = (clamp(RHO_V*V_cur[0] + G_REXP*rvp, 0, 1), clamp(RHO_V*V_cur[1] + G_REXP*rvn, 0, 1))
 *
 * 这条测试守三件事：
 *   ① 算术是设计稿那一条（ρ=0.9 保留 / γ=0.3 注入 / 0..1 夹紧 / 两通道分开算）；
 *   ② 口径是设计稿那一条（只算相关度 ≥ 0.4 的命中；全都低于门槛时退回全部 picks）；
 *   ③ 没想起东西时**原样返回**——不许顺手把心境往下拽（那是睡眠巩固的活）。
 *
 * 还有一条工程约束：reactivation 只报数，不写盘、不改检索结果；
 * 所以这里同时断言「不带 mood 时 affect === null」「enabled:false 时 affect === null」。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RHO_V, G_REXP, REACTIVATE_THETA,
  evokedFromRecall, reactivateValence, valenceFromMood,
} from '../src/mood-valence.js';
import { rerankRecall, navigateRecall } from '../src/recall-rerank.js';
import {
  queryCore, corePromptBlock, normalizeCoreTerminalConfig, CORE_TERMINAL_VERSION,
} from '../src/core-terminal.js';

const near = (actual, expected, msg = '') => {
  assert.ok(Math.abs(Number(actual) - Number(expected)) < 1e-9, `${msg} 期望 ${expected}，实际 ${actual}`);
};

const rec = (id, vp, vn, extra = {}) => ({
  id, text: `记录 ${id} 的正文`, weight: 5, eValencePos: vp, eValenceNeg: vn,
  eIntensity: 0.5, eLabel: vp >= vn ? 'joy' : 'sadness', clarity: 'clear', ...extra,
});

// ── 1. 常量与口径 ────────────────────────────────────────────────────────────
test('常量 = 设计稿（RHO_V 0.9 / G_REXP 0.3 / 门槛 0.4）', () => {
  assert.equal(RHO_V, 0.9);
  assert.equal(G_REXP, 0.3);
  assert.equal(REACTIVATE_THETA, 0.4);
  assert.equal(CORE_TERMINAL_VERSION, 6); // v6：多了 evidenceCount / affectMass
});

// ── 2. 唤起源：简单平均 + 相关度门槛 ─────────────────────────────────────────
test('evokedFromRecall：只算相关度 ≥ 门槛的命中（picks 形状）', () => {
  const picks = [
    { rec: rec('a', 0.8, 0.1), rel: 0.9 },
    { rec: rec('b', 0.2, 0.6), rel: 0.6 },
    { rec: rec('c', 1.0, 1.0), rel: 0.1 },   // 门槛以下：不该算进来
  ];
  const out = evokedFromRecall(picks);
  near(out.Vp, (0.8 + 0.2) / 2, 'Vp 是相关命中的简单平均');
  near(out.Vn, (0.1 + 0.6) / 2, 'Vn 同上');
  assert.equal(out.count, 2);
  assert.equal(out.relevantCount, 2);
  assert.equal(out.source, 'relevant');
});

test('evokedFromRecall：全都低于门槛 → 退回全部 picks（设计稿 src = relevant or picked）', () => {
  const picks = [
    { rec: rec('a', 0.4, 0.0), rel: 0.2 },
    { rec: rec('b', 0.6, 0.2), rel: 0.1 },
  ];
  const out = evokedFromRecall(picks);
  assert.equal(out.count, 2);
  assert.equal(out.relevantCount, 0);
  assert.equal(out.source, 'picked');
  assert.equal(out.usedAll, true);
  near(out.Vp, 0.5);
  near(out.Vn, 0.1);
});

test('evokedFromRecall：裸记录（没有 rel）算相关；空数组 → count 0', () => {
  const out = evokedFromRecall([rec('a', 0.3, 0.3), rec('b', 0.7, 0.1)]);
  near(out.Vp, 0.5);
  near(out.Vn, 0.2);
  const empty = evokedFromRecall([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.source, 'empty');
});

test('evokedFromRecall：兼容 Python 侧的 Vp/Vn 字段名', () => {
  const out = evokedFromRecall([{ Vp: 0.9, Vn: 0.05 }]);
  near(out.Vp, 0.9);
  near(out.Vn, 0.05);
});

// ── 3. 再激活算术 ───────────────────────────────────────────────────────────
test('reactivateValence：两通道分别 clamp(ρ·V_cur + γ·唤起, 0, 1)', () => {
  const mood = valenceFromMood({ emotion: '开心', intensity: 60 });  // V=0.33 → Vcp=0.33
  near(mood.Vcp, 0.33);
  const out = reactivateValence(mood, { Vp: 0.8, Vn: 0.0, count: 2 });
  assert.equal(out.applied, true);
  near(out.after.Vcp, Math.min(1, RHO_V * 0.33 + G_REXP * 0.8), '正通道');
  near(out.after.Vcn, 0, '负通道（唤起里没有负性）');
  near(out.after.V, out.after.Vcp - out.after.Vcn);
  near(out.delta.Vcp, out.after.Vcp - 0.33);
  assert.equal(out.count, 2);
});

test('reactivateValence：上限 1 夹紧（0.9·0.9 + 0.3·1 > 1）', () => {
  const out = reactivateValence({ Vcp: 0.9, Vcn: 0 }, { Vp: 1, Vn: 0.4, count: 1 });
  assert.equal(out.after.Vcp, 1);
  near(out.after.Vcn, 0.3 * 0.4);
});

test('reactivateValence：count=0 原样返回，且 applied=false', () => {
  const mood = { Vcp: 0.4, Vcn: 0.2, V: 0.2 };
  const out = reactivateValence(mood, { Vp: 0.9, Vn: 0.9, count: 0 });
  assert.equal(out.applied, false);
  assert.deepEqual(out.after, out.before);
  assert.equal(out.delta.V, 0);
});

test('reactivateValence：不改入参、不改返回的对象身份', () => {
  const mood = Object.freeze({ Vcp: 0.2, Vcn: 0.1 });
  const out = reactivateValence(mood, { Vp: 0.5, Vn: 0.2, count: 1 });
  assert.equal(mood.Vcp, 0.2);
  assert.equal(mood.Vcn, 0.1);
  assert.notEqual(out.after, mood);
  assert.equal(out.before.Vcp, 0.2);
});

// ── 4. 重排层接线：affect 只在给了 mood 时出现 ───────────────────────────────
function pool() {
  return [
    rec('a', 0.9, 0.0, { title: '游戏 显卡 装机', text: '上次说的那个游戏 显卡 装机' }),
    rec('b', 0.0, 0.8, { title: '游戏 显卡 坏了', text: '游戏 显卡 坏了 那次很烦' }),
  ];
}

test('rerankRecall：给了 mood → affect 有值，且 picks 顺序不受影响', () => {
  const cfg = { topN: 2 };
  const withMood = rerankRecall({ query: '游戏 显卡', records: pool(), config: cfg, mood: { V: 0.3, Vcp: 0.3, Vcn: 0 } });
  const without = rerankRecall({ query: '游戏 显卡', records: pool(), config: cfg });
  assert.equal(without.affect, null, '没 mood 就不该编出一个 affect');
  assert.ok(withMood.affect && withMood.affect.applied === true);
  assert.deepEqual(withMood.picks.map((p) => p.rec.id), without.picks.map((p) => p.rec.id), '再激活不许改检索顺序');
});

test('rerankRecall：reactivate.enabled=false → affect 为 null（配置白名单要认得住）', () => {
  const out = rerankRecall({
    query: '游戏 显卡', records: pool(),
    config: { topN: 2, reactivate: { enabled: false } },
    mood: { V: 0.3, Vcp: 0.3, Vcn: 0 },
  });
  assert.equal(out.affect, null);
});

test('rerankRecall：没命中的话（picks 空）就不算再激活', () => {
  const out = rerankRecall({
    query: '完全不相关的一句', records: pool(),
    config: { topN: 2 }, mood: { V: 0.3, Vcp: 0.3, Vcn: 0 },
  });
  assert.equal(out.picks.length, 0);
  assert.equal(out.affect, null);
});

test('navigateRecall：按最终 picks 重算（第二层「顺着线索想起来」的也算）', () => {
  const seed = rec('seed', 0.9, 0.0, { title: '游戏 显卡', text: '游戏 显卡 装机', tags: ['装机'] });
  const linked = rec('linked', 0.0, 0.9, { title: '装机 踩坑', text: '装机 踩坑 那次', tags: ['装机'] });
  const out = navigateRecall({
    query: '游戏 显卡', records: [seed, linked],
    config: { topN: 3, maxSteps: 2, perStep: 3 },
    mood: { V: 0, Vcp: 0, Vcn: 0 },
  });
  assert.ok(out.picks.length >= 1);
  assert.ok(out.affect && out.affect.applied === true);
  assert.equal(out.affect.count, out.picks.length, 'affect.count 必须反映最终 picks 条数');
});

// ── 5. 决策终端接线：context.mood → out.reactivation → 引导块一行 ─────────────
function terminalCard() {
  return {
    records: [
      rec('m1', 0.9, 0.0, { text: '上次一起装机很开心', importance: 80 }),
      rec('m2', 0.0, 0.9, { text: '显卡坏了那次很烦', importance: 70 }),
    ],
    schemas: [],
  };
}

test('queryCore：给了 context.mood 才返回 reactivation', () => {
  const base = {
    message: '装机的事', card: terminalCard(),
    config: { enabled: true, predict: { enabled: true } },
  };
  const withMood = queryCore({ ...base, context: { venue: 'private', mood: { V: 0.2, Vcp: 0.2, Vcn: 0 } } });
  const without = queryCore({ ...base, context: { venue: 'private' } });
  assert.equal(without.reactivation, null);
  assert.ok(withMood.reactivation && typeof withMood.reactivation.applied === 'boolean');
  if (withMood.prediction && withMood.prediction.Vp + withMood.prediction.Vn > 0) {
    assert.equal(withMood.reactivation.applied, true);
  }
});

test('queryCore：reactivate.enabled=false 时不算（哪怕给了 mood）', () => {
  const out = queryCore({
    message: '装机的事', card: terminalCard(),
    context: { venue: 'private', mood: { V: 0.2, Vcp: 0.2, Vcn: 0 } },
    config: { enabled: true, predict: { enabled: true }, reactivate: { enabled: false } },
  });
  assert.equal(out.reactivation, null);
});

test('corePromptBlock：|ΔV| ≥ 0.03 才写「这会儿的心气」，line:false 时不写', () => {
  const out = {
    meta: { enabled: true, who: '' },
    decision: '趋近',
    prediction: { Vp: 1, Vn: 0, I: 0.6, approach: 0.7 },
    reactivation: { applied: true, before: { V: 0 }, after: { V: 0.4 }, delta: { V: 0.4 }, count: 2 },
    memories: [],
    schemas: [],
    liking: [],
  };
  const text = corePromptBlock(out, { maxChars: 900 });
  assert.ok(text.includes('这会儿的心气'), `引导块里应有心气一行，实际：${text}`);
  const quiet = corePromptBlock({ ...out, reactivation: { ...out.reactivation, delta: { V: 0.01 } } }, { maxChars: 900 });
  assert.ok(!quiet.includes('这会儿的心气'), '波动小于阈值不该写成一行套话');
  const noLine = corePromptBlock({ ...out, reactivation: { ...out.reactivation, renderLine: false } }, { maxChars: 900 });
  assert.ok(!noLine.includes('这会儿的心气'), 'line:false 必须真的不写');
});

test('normalizeCoreTerminalConfig：reactivate 默认开、line 默认写', () => {
  const cfg = normalizeCoreTerminalConfig({ enabled: true });
  assert.equal(cfg.reactivate.enabled, true);
  assert.equal(cfg.reactivate.line, true);
  assert.equal(cfg.reactivate.rho, 0.9);
  assert.equal(cfg.reactivate.gamma, 0.3);
});