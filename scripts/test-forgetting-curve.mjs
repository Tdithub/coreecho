/**
 * test-forgetting-curve.mjs —— src/forgetting-curve.js 的单测
 * 覆盖：默认开 / 参数钳制 / λ 公式 / exp 与 power 两种形态 / 回冲 / 抑制 / 干扰 / 淡化池状态机
 *       / 无意识层与闯入 / 消退与重巩固（设计稿 v49/v50，[localpatch:unconscious]）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FORGETTING_VERSION, W_MAX, TAU_INT, LABEL_G, LABEL_FINE_OF, DEFAULT_FORGETTING_CONFIG,
  normalizeForgettingConfig, labelGOf, lambdaOf, expDecay, powerDecay, decayWeight,
  rechargeWeight, suppressionTerm, retroInterference, proactiveCrowd,
  nextDecayState, stepForgetting, wFloorOf, intrude, extinction, extinctionStep, extinctionRevival,
} from '../src/forgetting-curve.js';

test('版本号与上限', () => {
  // 3：新增无意识层出口（extinctionStep / extinctionRevival，设计稿 v50「淡下去不是压下去」）。
  assert.equal(FORGETTING_VERSION, 3);
  assert.equal(W_MAX, 10);
  assert.equal(DEFAULT_FORGETTING_CONFIG.enabled, true); // 2026-12-01 用户 m07496「w接管」：默认翻成开
  assert.equal(DEFAULT_FORGETTING_CONFIG.mode, 'exp');
  // λ0 现值 0.01（2026-12-01 用户 m07818「λ₀=0.02 改为 0.01」，半衰 ~69 天）。
  // 历史：11-19 曾 0.005（怕 0.02 一年抹掉 756/764 条）→ 11-23 拍板按设计稿回 0.02
  // （归档兜底 + 容量对齐就位）→ 12-01 定 0.01。线上 config 同步 0.01，两套口径不许打架。
  assert.equal(DEFAULT_FORGETTING_CONFIG.lambda0, 0.01);
  // 2026-11-22 新增：永久残底 + 闪光耐受 + 永久判定阈值
  assert.equal(DEFAULT_FORGETTING_CONFIG.wFloor, 0.2);
  // [spec-sync-2026-12-01] 0.3 → 0.5：设计稿 v33「正性记忆保护」同批（闪光灯不再近乎永生）。
  assert.equal(DEFAULT_FORGETTING_CONFIG.flashDecayFactor, 0.5);
  assert.equal(DEFAULT_FORGETTING_CONFIG.permanentImportance, 85);
});

test('默认开：只有显式 enabled:false 才关（2026-12-01「w接管」前的纪律是只有显式 true 才开）', () => {
  assert.equal(normalizeForgettingConfig({}).enabled, true);
  assert.equal(normalizeForgettingConfig(null).enabled, true);
  assert.equal(normalizeForgettingConfig('x').enabled, true);
  assert.equal(normalizeForgettingConfig({ enabled: 'true' }).enabled, true);
  assert.equal(normalizeForgettingConfig({ enabled: false }).enabled, false);
  assert.equal(normalizeForgettingConfig({ enabled: true }).enabled, true);
});

test('mode 只认 power，其余回落 exp', () => {
  assert.equal(normalizeForgettingConfig({ mode: 'power' }).mode, 'power');
  assert.equal(normalizeForgettingConfig({ mode: 'exp' }).mode, 'exp');
  assert.equal(normalizeForgettingConfig({ mode: 'CHAOS' }).mode, 'exp');
});

test('数值钳制：越界参数被夹回可用区间', () => {
  const c = normalizeForgettingConfig({
    lambda0: -1, rhoLam: 99, theta1: 999, theta2: -5, mFade: 0.4, dPower: 0, tau: 0,
  });
  assert.equal(c.lambda0, 0);
  assert.equal(c.rhoLam, 10);
  assert.equal(c.theta1, 5);
  assert.equal(c.theta2, 0);
  assert.equal(c.mFade, 1);
  assert.equal(c.dPower, 0.01);
  assert.equal(c.tau, 0.01);
});

test('labelG：七细标签 + 六粗档都在，未知标签按 1.0', () => {
  const keys = Object.keys(LABEL_G);
  for (const k of ['joy', 'calm', 'anger', 'sadness', 'fear', 'disgust', 'surprise']) {
    assert.ok(keys.includes(k), `缺细标签 ${k}`);
  }
  for (const k of ['正面', '中性', '混合', '约定', '负面', '冲突']) {
    assert.ok(keys.includes(k), `缺粗档 ${k}`);
  }
  // [spec-sync-2026-12-01] 细标签改为设计稿 v50 的 G_LABEL（v33 正性记忆保护收敛后的值）
  assert.equal(labelGOf('joy', DEFAULT_FORGETTING_CONFIG), 0.9);
  assert.equal(labelGOf('calm', DEFAULT_FORGETTING_CONFIG), 1.0);
  assert.equal(labelGOf('anger', DEFAULT_FORGETTING_CONFIG), 0.9);
  assert.equal(labelGOf('sadness', DEFAULT_FORGETTING_CONFIG), 0.8);
  assert.equal(labelGOf('fear', DEFAULT_FORGETTING_CONFIG), 0.7);
  assert.equal(labelGOf('disgust', DEFAULT_FORGETTING_CONFIG), 1.1);
  assert.equal(labelGOf('surprise', DEFAULT_FORGETTING_CONFIG), 1.0);
  // 中文别名与英文同值
  assert.equal(labelGOf('恐惧', DEFAULT_FORGETTING_CONFIG), labelGOf('fear', DEFAULT_FORGETTING_CONFIG));
  assert.equal(labelGOf('厌恶', DEFAULT_FORGETTING_CONFIG), labelGOf('disgust', DEFAULT_FORGETTING_CONFIG));
  // 粗档跟 LABEL_FINE_OF 的映射同值（冲突→fear 0.7 / 约定→calm 1.0）
  assert.equal(labelGOf('冲突', DEFAULT_FORGETTING_CONFIG), 0.7);
  assert.equal(labelGOf('约定', DEFAULT_FORGETTING_CONFIG), 1.0);
  assert.equal(labelGOf('莫名其妙', DEFAULT_FORGETTING_CONFIG), 1.0);
  assert.equal(labelGOf('', DEFAULT_FORGETTING_CONFIG), 1.0);
  // 粗→细规范名（审计用）
  assert.equal(LABEL_FINE_OF['冲突'], 'fear');
  assert.equal(LABEL_FINE_OF['约定'], 'calm');
});

test('闪光耐受：flashbulb 记录的 λ 乘 flashDecayFactor，掉得更少', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const lam = lambdaOf(0.4, '负面', cfg);
  const lamFlash = lambdaOf(0.4, '负面', cfg, { flashbulb: true });
  assert.ok(Math.abs(lamFlash - lam * 0.5) < 1e-12, `闪光 λ 应打 5 折：${lamFlash} vs ${lam}`);
  // exp 形态：30 天后闪光记录保留更多
  const normal = expDecay(6, 0.4, '负面', 30, cfg);
  const flash = expDecay(6, 0.4, '负面', 30, cfg, { flashbulb: true });
  assert.ok(flash > normal, `闪光应更难忘：${flash} vs ${normal}`);
  // power 形态：耐受落在 d 上，同年龄保留更多
  const pCfg = { ...cfg, mode: 'power' };
  const pNormal = powerDecay(6, 200, pCfg);
  const pFlash = powerDecay(6, 200, pCfg, { flashbulb: true });
  assert.ok(pFlash > pNormal, `power 闪光应更难忘：${pFlash} vs ${pNormal}`);
  // 非闪光记录行为不变
  assert.equal(decayWeight(6, { intensity: 0.4, label: '负面', steps: 30 }, cfg), normal);
});

test('配置钳制：wFloor / flashDecayFactor / permanentImportance 越界被夹回', () => {
  const c = normalizeForgettingConfig({ wFloor: 99, flashDecayFactor: 0, permanentImportance: 999 });
  assert.equal(c.wFloor, 5);
  assert.equal(c.flashDecayFactor, 0.05);
  assert.equal(c.permanentImportance, 100);
  assert.equal(normalizeForgettingConfig({}).wFloor, 0.2);
});

test('永久残底：pinned/anchor/flashbulb/importance≥85 不跌破 wFloor 且恒为 active', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const perms = [
    { weight: 8, pinned: true },
    { weight: 8, anchor: true },
    { weight: 8, flashbulb: true },
    { weight: 8, importance: 90 },
  ];
  for (const base of perms) {
    const rec = { eIntensity: 0, eLabel: '中性', fadeStreak: 0, forgetState: 'active', ...base };
    const step = stepForgetting(rec, { ageDays: 1, steps: 3650 }, cfg);
    assert.equal(step.permanent, true);
    // [localpatch:long-term-decay] 2026-12-07：残底从固定 wFloor(0.2) 改成按比例 permanentFloor(0.12)
    // —— 永久记忆也会淡，只是淡到 12% 就停住、且状态恒 active（永远不会被遗忘）。
    assert.ok(step.weight >= (cfg.permanentFloor ?? 0.12) - 1e-9, `永久记忆不该跌破 permanentFloor：${step.weight}`);
    assert.equal(step.state, 'active');
    assert.equal(step.streak, 0);
  }
  // 普通记录照旧能掉进淡化池（0.12 × 0.995^400 ≈ 0.016 < θ1=0.1）
  const plain = { weight: 0.12, eIntensity: 0, eLabel: '中性', fadeStreak: 0, forgetState: 'active' };
  const s1 = stepForgetting(plain, { ageDays: 1, steps: 400 }, cfg);
  assert.equal(s1.permanent, false);
  assert.ok(s1.weight < 0.05, `普通记录应继续衰减到 θ2 以下：${s1.weight}`);
  assert.equal(s1.state, 'fading');
  assert.equal(s1.streak, 1);
});

test('残底不抬升：已低于地板的记录不因 permanent 而涨回去', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const low = { weight: 0.05, pinned: true, eIntensity: 0, eLabel: '中性' };
  const step = stepForgetting(low, { ageDays: 1, steps: 1 }, cfg);
  assert.ok(step.weight <= 0.05 + 1e-9, `不许凭空抬升：${step.weight}`);
  assert.equal(step.state, 'active');
});

test('wFloorOf：判定理由齐全，被判永久才给地板', () => {
  assert.deepEqual(wFloorOf({ pinned: true }).reasons, ['pinned']);
  assert.deepEqual(wFloorOf({ anchor: true }).reasons, ['anchor']);
  assert.deepEqual(wFloorOf({ flashbulb: true }).reasons, ['flashbulb']);
  assert.deepEqual(wFloorOf({ importance: 85 }).reasons, ['importance']);
  const none = wFloorOf({ importance: 84 });
  assert.equal(none.permanent, false);
  assert.equal(none.floor, DEFAULT_FORGETTING_CONFIG.permanentFloor);
  const offFloor = wFloorOf({ pinned: true }, { ...DEFAULT_FORGETTING_CONFIG, wFloor: 0 });
  assert.equal(offFloor.permanent, false);
});

test('labelG 可覆盖且被钳制', () => {
  const c = normalizeForgettingConfig({ labelG: { 冲突: 0.1, 正面: 99 } });
  assert.equal(c.labelG['冲突'], 0.2);
  assert.equal(c.labelG['正面'], 3);
  assert.equal(labelGOf('冲突', c), 0.2);
});

test('λ 公式：I=0 取基准；I 越高越慢；顽固标签更慢', () => {
  assert.equal(lambdaOf(0, '中性', DEFAULT_FORGETTING_CONFIG), 0.01); // 2026-12-01 m07818：λ0 0.02→0.01
  const slow = lambdaOf(0.5, '中性', DEFAULT_FORGETTING_CONFIG);
  assert.ok(slow < 0.01, `I=0.5 应更慢，实际 ${slow}`);
  assert.ok(Math.abs(slow - 0.01 * Math.exp(-1)) < 1e-12);
  assert.ok(lambdaOf(0, '冲突', DEFAULT_FORGETTING_CONFIG) < lambdaOf(0, '正面', DEFAULT_FORGETTING_CONFIG));
  // [spec-sync-2026-12-01] v33 把 calm 从 1.1 收敛到 1.0 → 「约定」不再比「中性」慢，两者同速
  assert.equal(lambdaOf(0, '约定', DEFAULT_FORGETTING_CONFIG), lambdaOf(0, '中性', DEFAULT_FORGETTING_CONFIG));
});

test('expDecay：steps=0 不动；单步 = W(1−λ)；多步等于复合幂', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  assert.equal(expDecay(5, 0, '中性', 0, cfg), 5);
  // 单步 = W(1−λ0) = W×0.99（λ0=0.01，2026-12-01 m07818）
  assert.ok(Math.abs(expDecay(5, 0, '中性', 1, cfg) - 5 * 0.99) < 1e-12);
  const ten = expDecay(5, 0, '中性', 10, cfg);
  assert.ok(Math.abs(ten - 5 * Math.pow(0.99, 10)) < 1e-12);
  // 循环推进 10 步应与复合公式一致
  let w = 5;
  for (let i = 0; i < 10; i += 1) w = expDecay(w, 0, '中性', 1, cfg);
  assert.ok(Math.abs(w - ten) < 1e-9);
});

test('expDecay：强度高的记忆衰减更慢（同标签同权重）', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const low = expDecay(5, 0, '负面', 30, cfg);
  const high = expDecay(5, 1, '负面', 30, cfg);
  assert.ok(high > low, `I=1 应更难忘：${high} vs ${low}`);
});

test('powerDecay：越老每步掉得越少（长尾），且 tau/dPower 生效', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const f0 = powerDecay(10, 0, cfg) / 10;
  const f100 = powerDecay(10, 100, cfg) / 10;
  assert.ok(f100 > f0, `老年份应保留更多：${f100} vs ${f0}`);
  assert.ok(Math.abs(f0 - Math.pow(0.5, 0.2)) < 1e-12);
  const steeper = { ...cfg, dPower: 1 };
  assert.ok(powerDecay(10, 10, steeper) < powerDecay(10, 10, cfg));
});

test('decayWeight 按 mode 分派', () => {
  const exp = { ...DEFAULT_FORGETTING_CONFIG, mode: 'exp' };
  const pow = { ...DEFAULT_FORGETTING_CONFIG, mode: 'power' };
  assert.equal(decayWeight(5, { intensity: 0, label: '中性', steps: 1, ageDays: 50 }, exp), expDecay(5, 0, '中性', 1, exp));
  assert.equal(decayWeight(5, { intensity: 0, label: '中性', steps: 1, ageDays: 50 }, pow), powerDecay(5, 50, pow));
});

test('rechargeWeight：按剩余空间回冲，不越过上限', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  assert.ok(Math.abs(rechargeWeight(0, cfg) - 0.2) < 1e-12);
  assert.ok(rechargeWeight(9.9, cfg) < W_MAX);
  assert.ok(rechargeWeight(9.9, cfg) > 9.9);
  assert.equal(rechargeWeight(W_MAX, cfg), W_MAX);
});

test('suppressionTerm：Avo·(1−C)·μ，且不进 W（纯数值）', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  assert.ok(Math.abs(suppressionTerm(1, 0, cfg) - 0.6) < 1e-12);
  assert.equal(suppressionTerm(1, 1, cfg), 0);
  assert.equal(suppressionTerm(0, 0, cfg), 0);
  assert.ok(suppressionTerm(5, -1, cfg) <= 0.6);
});

test('retroInterference：相似度越高挤压越重', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  assert.equal(retroInterference(5, 0, cfg), 5);
  assert.ok(Math.abs(retroInterference(5, 1, cfg) - 5 * 0.7) < 1e-12);
  assert.ok(retroInterference(5, 0.5, cfg) > retroInterference(5, 0.9, cfg));
});

test('v19 对齐：TAU_INT=30；ageDays=0 / 省略与旧公式 W·max(0,1−δ·sim) 完全一致', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  assert.equal(TAU_INT, 30);
  for (const sim of [0, 0.25, 0.5, 0.75, 1]) {
    const oldFormula = 5 * Math.max(0, 1 - cfg.deltaInt * sim);
    assert.ok(Math.abs(retroInterference(5, sim, cfg) - oldFormula) < 1e-12,
      `三参数调用须等价旧公式 sim=${sim}`);
    assert.ok(Math.abs(retroInterference(5, sim, cfg, 0) - oldFormula) < 1e-12,
      `ageDays=0 须等价旧公式 sim=${sim}`);
  }
});

test('retroInterference：ageDays=30 按 exp(−1) 削弱干扰（W 保留更多）', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const w0 = retroInterference(5, 1, cfg, 0);   // 5·(1−0.3) = 3.5
  const w30 = retroInterference(5, 1, cfg, 30); // 5·(1−0.3·e^(−1))
  assert.ok(Math.abs(w0 - 5 * 0.7) < 1e-12, `age=0 基准应为 3.5：${w0}`);
  assert.ok(Math.abs(w30 - 5 * (1 - 0.3 * Math.exp(-1))) < 1e-12,
    `age=30 应使用 exp(−30/30)=exp(−1) 因子：${w30}`);
  assert.ok(w30 > w0, `年龄越大干扰越弱，W 应更大：${w30} vs ${w0}`);
  // 被挤压掉的量（干扰强度）随年龄下降
  assert.ok(5 - w30 < 5 - w0, `干扰强度应随年龄下降：${5 - w30} vs ${5 - w0}`);
});

test('retroInterference：年龄极大时干扰趋近 0，乘子钳到 0 不让 W 变负', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const huge = retroInterference(5, 1, cfg, 100000);
  assert.ok(Math.abs(huge - 5) < 1e-9, `年龄极大 → 干扰≈0，W≈原值：${huge}`);
  // 极端 deltaInt=2 + sim=1 + age=0：原式 1−2=−1，max(0,…) 钳成 0，结果 0 而非负数
  const harsh = { ...cfg, deltaInt: 2 };
  assert.equal(retroInterference(5, 1, harsh, 0), 0);
  assert.ok(retroInterference(5, 1, harsh, 0) >= 0);
});

test('SOUND：retroInterference 恒 >=0 且恒 <= 输入 W（含极端 δ/sim/age/W）', () => {
  const deltas = [0, 0.3, 1, 2];
  const sims = [0, 0.1, 0.5, 0.9, 1];
  const ages = [0, 1, 30, 365, 100000];
  const weights = [0, 0.05, 1, 5, 10];
  for (const deltaInt of deltas) {
    const cfg = { ...DEFAULT_FORGETTING_CONFIG, deltaInt };
    for (const W of weights) {
      for (const sim of sims) {
        for (const age of ages) {
          const r = retroInterference(W, sim, cfg, age);
          assert.ok(Number.isFinite(r), `结果须有限：W=${W} sim=${sim} age=${age}`);
          assert.ok(r >= 0, `SOUND 下界：结果恒 >=0，实际 ${r}`);
          assert.ok(r <= W, `SOUND 上界：结果恒 <= 输入 W=${W}，实际 ${r}`);
        }
      }
    }
  }
});

test('proactiveCrowd：Σ sim·act × δ，空输入为 0', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  assert.equal(proactiveCrowd([], cfg), 0);
  assert.equal(proactiveCrowd(null, cfg), 0);
  const v = proactiveCrowd([{ sim: 1, act: 1 }, { sim: 0.5, act: 2 }], cfg);
  assert.ok(Math.abs(v - 0.3 * 2) < 1e-12);
});

test('淡化池状态机：θ1 以上活跃、以下淡化、连续 mFade 步低于 θ2 才遗忘', () => {
  const cfg = { ...DEFAULT_FORGETTING_CONFIG, theta1: 1, theta2: 0.5, mFade: 3 };
  assert.deepEqual(nextDecayState(2, 5, cfg), { state: 'active', streak: 0 });
  assert.deepEqual(nextDecayState(0.9, 0, cfg), { state: 'fading', streak: 0 });
  assert.deepEqual(nextDecayState(0.4, 0, cfg), { state: 'fading', streak: 1 });
  assert.deepEqual(nextDecayState(0.4, 1, cfg), { state: 'fading', streak: 2 });
  assert.deepEqual(nextDecayState(0.4, 2, cfg), { state: 'forgotten', streak: 3 });
  // 中间回到 θ2 以上：streak 不再累加（但也不清零，只要还在 θ1 以下）
  assert.deepEqual(nextDecayState(0.8, 2, cfg), { state: 'fading', streak: 2 });
});

// ── [localpatch:unconscious] 设计稿 v49/v50：无意识层 / 闯入 / 消退与重巩固 ──

test('无意识层：负性强 → unconscious，负性弱/不传 → forgotten（向后兼容）', () => {
  const cfg = { ...DEFAULT_FORGETTING_CONFIG, theta1: 1, theta2: 0.5, mFade: 3 };
  assert.deepEqual(nextDecayState(0.4, 2, cfg, 0.8), { state: 'unconscious', streak: 3 });
  assert.deepEqual(nextDecayState(0.4, 2, cfg, 0.2), { state: 'forgotten', streak: 3 });
  assert.deepEqual(nextDecayState(0.4, 2, cfg), { state: 'forgotten', streak: 3 });
  // 关闭分流（unconsciousVn=0）→ 恒 forgotten
  assert.deepEqual(nextDecayState(0.4, 2, { ...cfg, unconsciousVn: 0 }, 0.9), { state: 'forgotten', streak: 3 });
});

test('intrude：强情绪把 unconscious 记录带回，负性越强越先闯、每次限 intrudeK 条', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const recs = [
    { id: 'a', forgetState: 'unconscious', eValenceNeg: 0.9 },
    { id: 'b', forgetState: 'unconscious', eValenceNeg: 0.2 },
    { id: 'c', forgetState: 'fading', eValenceNeg: 0.9 },
  ];
  // rng 恒 0：满情绪下负性最强 p=1.0 必闯，且只带回 1 条
  const out = intrude(recs, 2.0, cfg, () => 0);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'a');
  // 无情绪 → 不闯
  assert.equal(intrude(recs, 0, cfg, () => 0).length, 0);
  // 无 unconscious → 空
  assert.equal(intrude([{ id: 'x', forgetState: 'fading' }], 2.0, cfg, () => 0).length, 0);
  // rng 恒 1 → 概率 p≤1 时永不闯
  assert.equal(intrude([{ id: 'a', forgetState: 'unconscious', eValenceNeg: 0.9 }], 2.0, cfg, () => 1).length, 0);
});

test('消退：安全回想淡 Vn，威胁回想重巩固，重复安全回想逐渐淡到很低', () => {
  const cfg = DEFAULT_FORGETTING_CONFIG;
  const rec = { eValenceNeg: 0.8 };
  const faded = extinction(rec, true, cfg);
  assert.ok(faded < 0.8, `安全回想应消退：${faded}`);
  assert.ok(Math.abs(faded - 0.8 * 0.9) < 1e-12, `消退应为 0.8×0.9=0.72：${faded}`);
  const hardened = extinction(rec, false, cfg);
  assert.ok(hardened > 0.8, `威胁回想应重巩固：${hardened}`);
  assert.ok(Math.abs(hardened - 0.8 * 1.05) < 1e-12, `重巩固应为 0.8×1.05=0.84：${hardened}`);
  // 无负性 → 不操作
  assert.equal(extinction({ eValenceNeg: 0 }, true, cfg), 0);
  // 重复安全回想逐渐淡到接近 0
  let vn = 0.8;
  for (let i = 0; i < 20; i += 1) vn = extinction({ eValenceNeg: vn }, true, cfg);
  assert.ok(vn < 0.15, `20 次安全回想应淡到很低：${vn}`);
});

test('stepForgetting：走一步给出 weight/state/streak 与 changed', () => {
  const cfg = { ...DEFAULT_FORGETTING_CONFIG, theta1: 1, theta2: 0.5, mFade: 2 };
  const rec = { weight: 1.2, eIntensity: 0, eLabel: '中性', fadeStreak: 0, forgetState: 'active' };
  const s1 = stepForgetting(rec, { steps: 1 }, cfg);
  assert.ok(s1.weight < 1.2);
  assert.equal(s1.state, 'active');
  assert.equal(s1.changed, true);
  // 0.8 衰减后仍在 θ2 以上：只算"淡化",streak 不推进
  const heavy = { weight: 0.8, eIntensity: 0, eLabel: '中性', fadeStreak: 1, forgetState: 'fading' };
  const s2 = stepForgetting(heavy, { steps: 1 }, cfg);
  assert.equal(s2.state, 'fading');
  assert.equal(s2.streak, 1);
  // 0.4 衰减后跌破 θ2：streak 推进到 2 → 遗忘
  const dying = { weight: 0.4, eIntensity: 0, eLabel: '中性', fadeStreak: 1, forgetState: 'fading' };
  const s3 = stepForgetting(dying, { steps: 1 }, cfg);
  assert.equal(s3.state, 'forgotten');
  assert.equal(s3.streak, 2);
});

test('stepForgetting：pinned 由调用方跳过，本函数对 weight=0 不炸', () => {
  const s = stepForgetting({ weight: 0, eIntensity: 0, eLabel: '中性' }, { steps: 3 }, DEFAULT_FORGETTING_CONFIG);
  assert.equal(s.weight, 0);
  assert.equal(s.state, 'fading');
});

// ── [localpatch:v19-alignment] §12 图式永不删：图式条目在遗忘状态机侧必须拿到 W_floor ──

test('遗忘状态机：schema 条目归入永久档，永不进淡化池', () => {
  const cfg = { wFloor: 0.2, permanentImportance: 85 };
  const schemaRec = { id: 's1', weight: 0.5, source: 'schema', importance: 10, pinned: false, anchor: false };
  const normalRec = { id: 'n1', weight: 0.5, source: 'qq', importance: 10, pinned: false, anchor: false };
  const s = wFloorOf(schemaRec, cfg);
  assert.equal(s.permanent, true, 'schema 条目必须被判定为永久');
  assert.ok(s.reasons.includes('schema'), 'reasons 要写明是 schema 这条规则');
  assert.equal(s.floor, 0.2);
  const n = wFloorOf(normalRec, cfg);
  assert.equal(n.permanent, false, '普通记录不该被 schema 规则兜住');
  assert.ok(!n.reasons.includes('schema'));
  // kind:'schema' 也要认（两种写法都在历史数据里出现过）
  assert.equal(wFloorOf({ kind: 'schema' }, cfg).permanent, true);
});

// ── [localpatch:extinction-revival] 无意识层的出口（设计稿 v50「淡下去不是压下去」）──

test('消退一步：安全回想 → Vn 消退且计数 +1；威胁回想 → Vn 重巩固且计数归零（不动入参）', () => {
  const cfg = { ...DEFAULT_FORGETTING_CONFIG, extinctionRate: 0.1, reconsolRate: 0.05 };
  const rec = { eValenceNeg: 0.5, extinctionSafeCount: 2 };
  const safeStep = extinctionStep(rec, true, cfg);
  assert.ok(Math.abs(safeStep.vn - 0.45) < 1e-9, '安全回想 Vn ×0.9');
  assert.equal(safeStep.safeCount, 3, '安全回想计数 +1');
  const threatStep = extinctionStep(rec, false, cfg);
  assert.ok(Math.abs(threatStep.vn - 0.525) < 1e-9, '威胁回想 Vn ×1.05');
  assert.equal(threatStep.safeCount, 0, '刚被吓到过 → 暴露疗程重新计数');
  assert.deepEqual(rec, { eValenceNeg: 0.5, extinctionSafeCount: 2 }, '纯函数不得改入参');
});

test('上浮判据：只对 unconscious 生效，且「负性够低」与「安全次数够」缺一不可', () => {
  const cfg = { ...DEFAULT_FORGETTING_CONFIG, unconsciousVn: 0.5, extinctionReviveVnRatio: 0.4, extinctionReviveCount: 3 };
  const base = { eValenceNeg: 0.1, extinctionSafeCount: 3 };
  assert.equal(extinctionRevival({ ...base, forgetState: 'unconscious' }, cfg), true, '两条都满足 → 放行');
  assert.equal(extinctionRevival({ ...base, forgetState: 'fading' }, cfg), false, 'fading 归回冲管，不走这条门');
  assert.equal(extinctionRevival({ ...base, forgetState: 'active' }, cfg), false, 'active 本就在意识层');
  assert.equal(extinctionRevival({ ...base, forgetState: 'forgotten' }, cfg), false, 'forgotten 走归档，不上浮');
  assert.equal(extinctionRevival({ ...base, forgetState: 'unconscious', extinctionSafeCount: 2 }, cfg), false, '安全次数不够 → 不放行');
  assert.equal(extinctionRevival({ ...base, forgetState: 'unconscious', eValenceNeg: 0.3 }, cfg), false, '负性还疼（>0.2）→ 不放行');
  // 阈值可配：ratio 0.8 → 0.4 也算「够低」
  const loose = { ...cfg, extinctionReviveVnRatio: 0.8 };
  assert.equal(extinctionRevival({ ...base, forgetState: 'unconscious', eValenceNeg: 0.4 }, loose), true, '阈值可配');
  // 边界：1e-9 容差不能把「刚好在阈值上」判成失败
  assert.equal(extinctionRevival({ forgetState: 'unconscious', eValenceNeg: 0.2, extinctionSafeCount: 3 }, cfg), true, '刚好 0.2 → 放行');
});

test('上浮只认「被安全地反复提起」：时间把 Vn 衰减到很低但从未安全回想的记录不得上浮', () => {
  const cfg = { ...DEFAULT_FORGETTING_CONFIG, unconsciousVn: 0.5, extinctionReviveVnRatio: 0.4, extinctionReviveCount: 3 };
  // 设计稿点名要钉死的边界：Vn 只是被 λ 时间衰减到 0.02，一次都没被安全提起过 → 仍在无意识层。
  const decayedOnly = { forgetState: 'unconscious', eValenceNeg: 0.02, extinctionSafeCount: 0 };
  assert.equal(extinctionRevival(decayedOnly, cfg), false, '没有安全回想的证据就不许自己浮上来');
  // 老记录没有该字段（undefined）也不能当成「攒够了」
  assert.equal(extinctionRevival({ forgetState: 'unconscious', eValenceNeg: 0.02 }, cfg), false);
  // 计数用 step 一步步攒，攒满后由判定函数放行
  let rec = { forgetState: 'unconscious', eValenceNeg: 0.9, extinctionSafeCount: 0 };
  let steps = 0;
  while (!extinctionRevival(rec, cfg) && steps < 100) {
    const s = extinctionStep(rec, true, cfg);
    rec = { ...rec, eValenceNeg: s.vn, extinctionSafeCount: s.safeCount };
    steps += 1;
  }
  assert.ok(steps < 100, '一路安全回想最终必须能把它带出无意识层（否则就是单向阀）');
  assert.ok(steps >= 3, '至少要积累到 extinctionReviveCount 次');
});
