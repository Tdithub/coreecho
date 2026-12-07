import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepForgetting, normalizeForgettingConfig } from '../core/forgetting-curve.js';

test('舍入陷阱：权重能跌破 θ2 到达 forgotten（不被 round 卡在 0.050）', () => {
  const cfg = normalizeForgettingConfig({});
  // 从 θ2 正上方一点开始逐日衰减：旧 round 会卡在 0.050 永远 faded，现 floor 应跌到 forgotten。
  const rec = { weight: 0.06, eIntensity: 0, eLabel: '中性', fadeStreak: 0, forgetState: 'active' };
  for (let d = 1; d <= 200; d += 1) {
    const s = stepForgetting(rec, { ageDays: d, steps: 1 }, cfg);
    rec.weight = s.weight;
    rec.forgetState = s.state;
    rec.fadeStreak = s.streak;
  }
  assert.ok(rec.weight < (cfg.theta2 ?? 0.05), `权重应跌破 θ2：${rec.weight}`);
  assert.equal(rec.forgetState, 'forgotten', '应到达 forgotten，而非卡在 fading');
});

test('舍入陷阱：永久记忆 floor 不因 floor 舍入跌破残底', () => {
  const cfg = normalizeForgettingConfig({});
  const rec = { weight: 0.2, flashbulb: true, eIntensity: 0, eLabel: '中性', fadeStreak: 0, forgetState: 'active' };
  for (let d = 1; d <= 100; d += 1) {
    const s = stepForgetting(rec, { ageDays: d, steps: 1 }, cfg);
    rec.weight = s.weight;
    rec.forgetState = s.state;
  }
  assert.ok(rec.weight >= (cfg.permanentFloor ?? 0.12) - 1e-9, `永久记忆不跌破 permanentFloor：${rec.weight}`);
  assert.equal(rec.forgetState, 'active');
});
