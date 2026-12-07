import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WEIGHT_EFFECTS_VERSION, W_MAX,
  DEFAULT_SATIATION, DEFAULT_PEAK_END, DEFAULT_SPACING,
  normalizeSatiation, normalizePeakEnd, normalizeSpacing,
  satiationFactor, SATIATION_FLOOR, peakEndBoost, spacingBoost,
  PRIMACY_K, PRIMACY_BONUS, KAPPA_CTX,
  primacyBoost, recencyBoost, diversityPenalty,
  distinctLabelDays, satiationShareOf, applySatiationScale, retrievalScore,
} from '../src/weight-effects.js';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('版本号与权重上界', () => {
  assert.equal(WEIGHT_EFFECTS_VERSION, 1);
  assert.equal(W_MAX, 10.0);
});

test('normalizeSatiation 默认关 + 非对象输入', () => {
  assert.deepEqual(normalizeSatiation({}), { enabled: false, eta: 0.5, sameWindowH: 24, mode: 'count', sameWindowDays: 14 });
  assert.deepEqual(normalizeSatiation(null), { enabled: false, eta: 0.5, sameWindowH: 24, mode: 'count', sameWindowDays: 14 });
  assert.deepEqual(normalizeSatiation('x'), { enabled: false, eta: 0.5, sameWindowH: 24, mode: 'count', sameWindowDays: 14 });
});

test('normalizeSatiation 越界钳制', () => {
  const got = normalizeSatiation({ enabled: true, eta: 99, sameWindowH: 0 });
  assert.equal(got.enabled, true);
  assert.equal(got.eta, 3);           // 上限 3
  assert.equal(got.sameWindowH, 1);   // 下限 1 小时
});

test('normalizePeakEnd 默认关 + 钳制', () => {
  assert.deepEqual(normalizePeakEnd({}), { enabled: false, deltaPeak: 0.3, epsEnd: 0.2 });
  const got = normalizePeakEnd({ enabled: true, deltaPeak: -5, epsEnd: 9 });
  assert.equal(got.enabled, true);
  assert.equal(got.deltaPeak, 0);   // 下限 0
  assert.equal(got.epsEnd, 2);      // 上限 2
});

test('normalizeSpacing 默认关 + 钳制', () => {
  assert.deepEqual(normalizeSpacing({}), { enabled: false, rF: 0.05, tauSp: 3.0 });
  const got = normalizeSpacing({ enabled: true, rF: 2, tauSp: 0 });
  assert.equal(got.enabled, true);
  assert.equal(got.rF, 1);        // 上限 1
  assert.equal(got.tauSp, 0.1);   // 下限 0.1
});

test('satiationFactor：n=0 不衰减，负 n 视为 0', () => {
  assert.ok(near(satiationFactor(0, 0.5), 1));
  assert.ok(near(satiationFactor(-3, 0.5), 1));
});

test('satiationFactor：e^(−η·n)，压到地板不再往下', () => {
  assert.ok(near(satiationFactor(1, 0.5), Math.exp(-0.5)));
  // n=2 → e^(−1)=0.368 < 地板 0.4 → 被地板接住（同类再多也不归零）
  assert.ok(near(satiationFactor(2, 0.5), SATIATION_FLOOR));
  assert.ok(near(satiationFactor(100, 0.5), SATIATION_FLOOR));
});

test('satiationFactor：地板可覆盖', () => {
  assert.ok(near(satiationFactor(2, 0.5, 0.6), 0.6));
  // floor=0 等于无地板
  assert.ok(near(satiationFactor(2, 0.5, 0), Math.exp(-1.0)));
});

test('satiationFactor：eta 非法回落默认 0.5', () => {
  assert.ok(near(satiationFactor(1, -1), Math.exp(-0.5)));
  assert.ok(near(satiationFactor(1, 'x'), Math.exp(-0.5)));
});

test('peakEndBoost：少于 2 版返回 0', () => {
  assert.equal(peakEndBoost([]), 0);
  assert.equal(peakEndBoost(null), 0);
  assert.equal(peakEndBoost([{ I: 0.8 }]), 0);
});

test('peakEndBoost：峰值 + 结尾', () => {
  // 两版：峰值 0.8，结尾 0.8 → 0.3*0.8 + 0.2*0.8 = 0.4
  assert.ok(near(peakEndBoost([{ I: 0.2 }, { I: 0.8 }], { deltaPeak: 0.3, epsEnd: 0.2 }), 0.4));
  // 三版：峰值 0.9，结尾 0.3 → 0.3*0.9 + 0.2*0.3 = 0.33
  assert.ok(near(peakEndBoost([{ I: 0.9 }, { I: 0.5 }, { I: 0.3 }]), 0.33));
});

test('peakEndBoost：缺失 I 视为 0，I 越界钳到 1', () => {
  // 缺 I 的版本当 0，峰值取合法里的 1.5→钳成 1
  const got = peakEndBoost([{ I: 1.5 }, {}], { deltaPeak: 0.3, epsEnd: 0.2 });
  assert.ok(near(got, 0.3 * 1 + 0.2 * 0));
});

test('spacingBoost：Δt=0 无回冲', () => {
  assert.equal(spacingBoost(0, 1), 0);
});

test('spacingBoost：Δt→∞ 接近 rF·(1−W/W_MAX)', () => {
  const got = spacingBoost(100, 1);           // gain≈1
  assert.ok(near(got, 0.05 * (1 - 1 / 10), 1e-6));
});

test('spacingBoost：W 到 W_MAX 时饱和为 0', () => {
  assert.ok(near(spacingBoost(3, W_MAX), 0));
});

test('spacingBoost：Δ=τ 时 gain=1−e^(−1)', () => {
  const got = spacingBoost(3, 0);             // Δt=τ，W=0 → rF·(1−e^(−1))
  assert.ok(near(got, 0.05 * (1 - Math.exp(-1)), 1e-9));
});

test('三个效应默认都不开（只有显式 true 才开）', () => {
  assert.equal(DEFAULT_SATIATION.enabled, false);
  assert.equal(DEFAULT_PEAK_END.enabled, false);
  assert.equal(DEFAULT_SPACING.enabled, false);
  assert.equal(normalizeSatiation({ enabled: 1 }).enabled, false);   // 数字 1 不算 true
  assert.equal(normalizePeakEnd({ enabled: 'true' }).enabled, false);
});

// --- v21 四个 logit 侧时间机制（2026-11-22 对齐设计文稿） ---

test('v21 常量：PRIMACY_K=3 / PRIMACY_BONUS=0.3 / KAPPA_CTX=0.3', () => {
  assert.equal(PRIMACY_K, 3);
  assert.equal(PRIMACY_BONUS, 0.3);
  assert.equal(KAPPA_CTX, 0.3);
});

test('primacyBoost：1..K 给 bonus，0/K+1 及超界给 0', () => {
  for (const born of [1, 2, 3]) {
    assert.ok(near(primacyBoost(born), 0.3), `bornIndex=${born} 在首因窗口内应给 0.3`);
  }
  assert.equal(primacyBoost(0), 0, 'born=0 不在窗口内（py 的守卫是 0 < born）');
  assert.equal(primacyBoost(4), 0, 'K+1 超出窗口');
  assert.equal(primacyBoost(-2), 0, '负数不算首因');
  assert.equal(primacyBoost(Number.NaN), 0, 'NaN 不算首因');
  assert.equal(primacyBoost(1.5), 0, '非整数下标不算首因');
});

test('primacyBoost：K/bonus 可覆盖', () => {
  assert.equal(primacyBoost(5, { primacyK: 5, primacyBonus: 0.5 }), 0.5);
  assert.equal(primacyBoost(6, { primacyK: 5, primacyBonus: 0.5 }), 0);
  // 坏参数回落默认
  assert.equal(primacyBoost(2, { primacyK: 'x', primacyBonus: 'y' }), PRIMACY_BONUS);
});

test('recencyBoost：age=0 得 kappa，随时间指数衰减', () => {
  assert.ok(near(recencyBoost(0), 0.3), '刚发生：满额 0.3');
  assert.ok(near(recencyBoost(5), 0.3 * Math.exp(-1)), 'age=τ=5 天：0.3·e^(−1)');
  assert.ok(near(recencyBoost(10), 0.3 * Math.exp(-2)), 'age=2τ');
  // 单调递减
  assert.ok(recencyBoost(1) > recencyBoost(2), 'age 越大加分越小');
  assert.ok(recencyBoost(100) < 1e-8, 'age→∞ 趋近 0');
});

test('recencyBoost：负 age / NaN 按 0 处理，参数可覆盖且坏参数回默认', () => {
  assert.ok(near(recencyBoost(-5), 0.3), '负 age 夹到 0');
  assert.ok(near(recencyBoost(Number.NaN), 0.3), 'NaN 夹到 0');
  assert.ok(near(recencyBoost(5, { kappaRec: 1, tauRec: 5 }), Math.exp(-1)), 'kappa/tau 可覆盖');
  assert.ok(near(recencyBoost(5, { kappaRec: 'x', tauRec: 0 }), 0.3 * Math.exp(-1)), '坏参数回默认');
});

test('diversityPenalty：刚检索过罚最重，越久越趋近 0', () => {
  assert.ok(near(diversityPenalty(0), 0.3), 'days=0：DIV/(1+0)=0.3');
  assert.ok(near(diversityPenalty(1), 0.15), 'days=1：0.3/2');
  assert.ok(near(diversityPenalty(9), 0.03), 'days=9：0.3/10');
  assert.ok(diversityPenalty(0) > diversityPenalty(3), '越久罚越轻');
  assert.ok(diversityPenalty(1000) < 1e-3, '很久没检索趋近 0');
});

test('diversityPenalty：负天数按 0 处理，div 可覆盖且坏值回默认', () => {
  assert.ok(near(diversityPenalty(-3), 0.3), '负天数夹到 0');
  assert.ok(near(diversityPenalty(Number.NaN), 0.3), 'NaN 夹到 0');
  assert.ok(near(diversityPenalty(0, { div: 0.9 }), 0.9), 'div 可覆盖');
  assert.ok(near(diversityPenalty(0, { div: 'x' }), 0.3), '坏 div 回默认');
});

// ── [2026-12-07] 新颖度口径：按天计数 + 唯一实现（satiationShareOf / retrievalScore 收口到 weight-effects） ──

test('distinctLabelDays：同一天来多条只算一天，窗口外的和别的标签不算', () => {
  const DAY = 24 * 3600 * 1000;
  const base = Date.parse('2026-12-01T12:00:00Z');
  const at = (d, label = '中性', id = 'x' + d) => ({ id, eLabel: label, createdAt: new Date(base - d * DAY).toISOString() });
  const records = [
    at(0.1), at(0.2), at(0.3),          // 同一天三条 → 1 天
    at(1.0), at(1.4),                   // 前一天两条 → 1 天
    at(3.2),                            // 三天前一条 → 1 天
    at(2.0, '正面'),                    // 标签不同 → 不算
    at(20),                             // 窗口外（14 天）→ 不算
    at(0.1, '中性', 'self'),            // 自己 → 排除
  ];
  const n = distinctLabelDays(records, { label: '中性', at: base, windowDays: 14, excludeId: 'self' });
  assert.equal(n, 3, '0/1/3 天各一次 → 3');
  assert.equal(distinctLabelDays([], { label: '中性', at: base }), 0, '空表 0 天');
  assert.equal(distinctLabelDays(records, { label: '不存在', at: base }), 0, '没这标签 0 天');
});

test('normalizeSatiation：mode 只认 days，坏值回落 count；窗口天数夹在 1..90', () => {
  assert.equal(normalizeSatiation({ mode: 'days' }).mode, 'days');
  assert.equal(normalizeSatiation({ mode: '按天' }).mode, 'count', '中文/未知一律 count');
  assert.equal(normalizeSatiation({}).mode, 'count', '缺省 count（向后兼容）');
  assert.equal(normalizeSatiation({ sameWindowDays: 0 }).sameWindowDays, 1, '下限 1');
  assert.equal(normalizeSatiation({ sameWindowDays: 999 }).sameWindowDays, 90, '上限 90');
  assert.equal(normalizeSatiation({ sameWindowDays: 'x' }).sameWindowDays, DEFAULT_SATIATION.sameWindowDays);
});

test('satiationShareOf / applySatiationScale / retrievalScore：同一份实现，只影响检索分', () => {
  assert.equal(satiationShareOf({ satiationScale: 0.55 }), 0.55);
  assert.equal(satiationShareOf({}), 1, '没这字段按 1');
  assert.equal(satiationShareOf({ satiationScale: 'x' }), 1, '坏值按 1');
  assert.equal(satiationShareOf({ satiationScale: -1 }), 1, '负数按不打折（0 会把该条排序里彻底排除）');
  assert.equal(satiationShareOf({ satiationScale: 0 }), 1, '0 也按不打折');
  assert.equal(satiationShareOf({ satiationScale: 3 }), 1, '上限 1');

  assert.equal(applySatiationScale(0.8, { satiationScale: 0.5 }), 0.4);
  assert.equal(applySatiationScale(0.8, {}), 0.8, '无字段不打折');
  assert.equal(retrievalScore({ weight: 0.8, satiationScale: 0.5 }), 0.4);
  assert.equal(retrievalScore({ weight: 0.8 }), 0.8);
});
