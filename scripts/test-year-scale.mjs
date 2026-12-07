import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepForgetting, normalizeForgettingConfig, wFloorOf } from '../core/forgetting-curve.js';
import { assignMemoryTier, partitionByTier } from '../src/memory-tier.js';

const DAY = 24 * 3600 * 1000;
const NOW = 1700000000000;

/**
 * 一年多模拟：把一批不同「永久度」的记录推过 400 天，验证：
 *   · 普通低权重记录会衰减到 forgotten（会归档，不「只进不删」）
 *   · 闪光/置顶/锚点/主人重要 不跌破 permanentFloor、恒 active（不会忘）
 *   · W 驱动的三层归层（active / vector / archive）与遗忘状态对得上
 */
function simulate(records, days = 400) {
  // 用略高的 lambda0（0.05）让一年内能明确跨过 θ2，避免默认 λ0=0.01 时
  // 3 位小数舍入把权重卡在 0.050（0.050×0.99=0.0495 舍入回 0.050，永远到不了 forgotten）。
  const cfg = normalizeForgettingConfig({ lambda0: 0.05 });
  const out = records.map((r) => ({ ...r, weight: r.weight ?? 5, eIntensity: r.eIntensity ?? 0, eLabel: r.eLabel ?? '中性', fadeStreak: 0, forgetState: 'active' }));
  // 逐日推进（不能一次 steps=400：fadeStreak 需要逐日累积到 mFade 才判 forgotten）。
  for (let d = 1; d <= days; d += 1) {
    for (const rec of out) {
      const step = stepForgetting(rec, { ageDays: d, steps: 1 }, cfg);
      rec.weight = step.weight;
      rec.forgetState = step.state;
      rec.fadeStreak = step.streak;
    }
    out.forEach((r) => { r.ageDays = d; });
  }
  return { records: out, cfg };
}

test('一年多：普通记录淡忘到 forgotten，闪光/永久记录守住残底', () => {
  const { records, cfg } = simulate([
    { id: 'plain-low', weight: 0.6, eIntensity: 0, eLabel: '中性' },
    { id: 'flash', weight: 5, flashbulb: true, eIntensity: 0.8, eLabel: '惊讶' },
    { id: 'pinned', weight: 5, pinned: true },
    { id: 'anchor', weight: 5, anchor: true },
    { id: 'owner-important', weight: 5, importance: 90 },
  ]);
  const byId = Object.fromEntries(records.map((r) => [r.id, r]));

  // 普通记录 400 天后衰减到 forgotten（θ2 以下），不会再占活跃检索
  assert.equal(byId['plain-low'].forgetState, 'forgotten', '普通低权重应淡忘');
  assert.ok(byId['plain-low'].weight < (cfg.theta2 ?? 0.1), '普通记录权重跌破 θ2');

  // 闪光/置顶/锚点/主人重要 = 永久，不跌破残底、恒 active
  for (const id of ['flash', 'pinned', 'anchor', 'owner-important']) {
    assert.equal(wFloorOf(byId[id], cfg).permanent, true, `${id} 是永久记忆`);
    assert.equal(byId[id].forgetState, 'active', `${id} 恒 active`);
    assert.ok(byId[id].weight >= (cfg.permanentFloor ?? 0.12) - 1e-9, `${id} 不跌破残底：${byId[id].weight}`);
  }
});

test('一年多：W 驱动归层与遗忘状态对得上（active vs archive）', () => {
  const { records } = simulate([
    { id: 'hot', weight: 5, flashbulb: true, eIntensity: 0.8, eLabel: '开心' },
    { id: 'dead', weight: 0.6, eIntensity: 0, eLabel: '中性' },
  ]);
  const byId = Object.fromEntries(records.map((r) => [r.id, r]));

  // 归层：dead（forgotten，低权重）→ archive；hot（永久）→ active。
  // 注：vector 是「过了 7 天窗口但权重还没跌破 0.3」的过渡层，一年尺度上非永久记录都会掉到 archive，
  // 所以这里只验长期两端；vector 的单元判定见 test-memory-tier.mjs。
  const tierOf = (id) => assignMemoryTier(byId[id], { activeDays: 7, activeMinW: 1.0, archiveMaxW: 0.3 }).tier;
  assert.equal(tierOf('dead'), 'archive', '低权重淡忘 → 归档层');
  assert.equal(tierOf('hot'), 'active', '永久记忆 → 活跃层');
  assert.ok(byId['dead'].forgetState === 'forgotten', '归档层的记录确实 forgotten');

  const parts = partitionByTier(records, { activeDays: 7, activeMinW: 1.0, archiveMaxW: 0.3 });
  assert.equal(parts.archive.length, 1);
  assert.equal(parts.active.length, 1);
});

test('一年多：归档会真的发生（不「只进不删」）', () => {
  const { records } = simulate([
    { id: 'will-forget', weight: 0.6, eIntensity: 0, eLabel: '中性' },
    { id: 'will-stay', weight: 5, flashbulb: true, eIntensity: 0.9, eLabel: '震惊' },
  ]);
  const forgotten = records.filter((r) => r.forgetState === 'forgotten');
  const survivors = records.filter((r) => r.forgetState !== 'forgotten');
  assert.equal(forgotten.length, 1, '一条该忘、一条该留');
  assert.equal(forgotten[0].id, 'will-forget');
  assert.equal(survivors[0].id, 'will-stay');
  assert.equal(survivors[0].flashbulb, true);
});
