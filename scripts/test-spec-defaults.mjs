/**
 * [spec-sync-2026-12-01] 设计稿 ↔ CoreEcho core 默认值的对账测试。
 *
 * 为什么要有这条：CoreEcho 的参数默认值长期停在设计稿 v19/v2x 的取值上，而设计稿已经
 * 走到 v50（v30 每晚校准、v33 正性记忆保护都改过参数）。于是「代码默认」与「设计稿」
 * 悄悄分叉——最典型的两处：SLEEP_EMO_DECAY 停在 0.05（设计稿 v30 已改 0.002）、
 * consolidation.lambda0 停在 0.02（用户 m07818 已把 forgetting 侧改 0.01）。同一份记忆
 * 白天按 0.01 淡、夜里按 0.02 淡，两个半衰期打架，没有任何测试会报。
 *
 * 口径（用户 m00224）：
 *   · 除 W 值外，一律以设计稿为准 → 断言等于 `系统规格/emotion_memory_system.py` 的现值；
 *   · W 值沿用用户此前拍板 → λ0 = 0.01（m07818）、forgetting.enabled 默认 true（m07496）。
 *     这两条与设计稿不同，是**故意的**，所以单独写出来并注明出处，不许被「对齐测试」改回去。
 *
 * 只断言数值叶子；语义相同但归一化方式不同的（如 retrieval.moodGain 是 0..1 的强度比例，
 * 设计稿 MOOD_GAIN=5.0 是对 logit 的加成）不在此列，避免拿不同量纲的数字硬比。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_FORGETTING_CONFIG,
  LABEL_G,
  W_MAX,
} from '../src/forgetting-curve.js';
import {
  DEFAULT_CONSOLIDATION_CONFIG,
} from '../src/memory-consolidation.js';
import { DEFAULT_LIKING_CONFIG } from '../src/liking.js';
import { DEFAULT_MEMORY_CARD_CONFIG } from '../src/memory-card.js';

/** 设计稿现值（py 源码常量），只收本仓库也实现了的同名参数。 */
const SPEC = {
  // §4 W 与衰减
  W_MAX: 10.0,
  RHO_LAM: 2.0,
  D_POWER: 0.2,
  TAU: 1.0,
  R_BOOST: 0.2,
  // §5 编码
  ETA: 0.5,
  W_FLOOR: 0.2,
  // §6~§8 状态机与干扰
  DELTA_INT: 0.3,
  TAU_INT: 30.0,
  // §9 抑制与陌生度
  FAM_THETA: 0.3,
  // §10 好感
  NEG_BIAS: 1.0,
  KAPPA_LIKE: 0.3,
  RETRO: 0.3,
  // §22 回冲闸门 / §26 消退
  RECHARGE_THETA: 0.4,
  EXTINCTION_RATE: 0.1,
  RECONSOL_RATE: 0.05,
  EXTINCTION_SAFE_VN: 0.3,
  INTRUDE_BASE: 0.4,
  // §27b 闪光灯
  FLASH_SURPRISE: 0.7,
  FLASH_I: 0.5,
  FLASH_BOOST: 1.5,
  FLASH_DECAY_FACTOR: 0.5,
  // §27c 睡眠巩固（v30 每晚校准后的现值）
  REPLAY_THETA: 1.0,
  REPLAY_BOOST: 0.01,
  SLEEP_EMO_DECAY: 0.002,
};

/** 用户拍板值（与设计稿不同，故意保留）。 */
const USER_LOCKED = {
  lambda0: { value: 0.01, why: 'm07818「λ₀=0.02 改为 0.01」，半衰 ~69 天' },
  enabled: { value: true, why: 'm07496「w 接管」——W 曲线转正，默认开' },
};

test('W 与衰减参数：与设计稿一致（λ0 与 enabled 属用户拍板，单独断言）', () => {
  const f = DEFAULT_FORGETTING_CONFIG;
  assert.equal(W_MAX, SPEC.W_MAX);
  assert.equal(f.wMax, SPEC.W_MAX);
  assert.equal(f.rhoLam, SPEC.RHO_LAM);
  assert.equal(f.dPower, SPEC.D_POWER);
  assert.equal(f.tau, SPEC.TAU);
  assert.equal(f.rBoost, SPEC.R_BOOST);
  assert.equal(f.wFloor, SPEC.W_FLOOR);
});

test('用户拍板的 W 值不被「对齐设计稿」改回去', () => {
  assert.equal(DEFAULT_FORGETTING_CONFIG.lambda0, USER_LOCKED.lambda0.value,
    `λ0 应为用户拍板的 ${USER_LOCKED.lambda0.value}（${USER_LOCKED.lambda0.why}），不是设计稿的 0.02`);
  assert.equal(DEFAULT_FORGETTING_CONFIG.enabled, USER_LOCKED.enabled.value,
    `forgetting.enabled 应为用户拍板的 true（${USER_LOCKED.enabled.why}）`);
});

test('干扰 / 抑制 / 好感参数：与设计稿一致', () => {
  const f = DEFAULT_FORGETTING_CONFIG;
  assert.equal(f.deltaInt, SPEC.DELTA_INT);
  assert.equal(f.extinctionRate, SPEC.EXTINCTION_RATE);
  assert.equal(f.reconsolRate, SPEC.RECONSOL_RATE);
  assert.equal(f.extinctionSafeVn, SPEC.EXTINCTION_SAFE_VN);
  assert.equal(f.intrudeBase, SPEC.INTRUDE_BASE);
  assert.equal(f.rechargeTheta, SPEC.RECHARGE_THETA);
  assert.equal(DEFAULT_LIKING_CONFIG.negBias, SPEC.NEG_BIAS);
  assert.equal(DEFAULT_LIKING_CONFIG.kappaLike, SPEC.KAPPA_LIKE);
  assert.equal(DEFAULT_LIKING_CONFIG.rLike, SPEC.RETRO, '设计稿 RETRO，JS 侧叫 rLike');
});

test('G_LABEL：七细标签等于设计稿 v33 收敛后的取值', () => {
  const expected = {
    joy: 0.9, calm: 1.0, anger: 0.9, sadness: 0.8, fear: 0.7, disgust: 1.1, surprise: 1.0,
  };
  for (const [label, g] of Object.entries(expected)) {
    assert.equal(LABEL_G[label], g, `G_LABEL.${label} 应为 ${g}`);
  }
});

test('闪光灯 / 睡眠巩固：与设计稿 v30/v33 现值一致（不是 v26 的旧值）', () => {
  const c = DEFAULT_CONSOLIDATION_CONFIG;
  assert.equal(c.flashSurprise, SPEC.FLASH_SURPRISE);
  assert.equal(c.flashI, SPEC.FLASH_I);
  assert.equal(c.flashBoost, SPEC.FLASH_BOOST);
  assert.equal(c.flashDecayFactor, SPEC.FLASH_DECAY_FACTOR, 'v33：0.3→0.5，闪光灯不再近乎永生');
  assert.equal(c.replayTheta, SPEC.REPLAY_THETA);
  assert.equal(c.replayBoost, SPEC.REPLAY_BOOST);
  assert.equal(c.sleepEmoDecay, SPEC.SLEEP_EMO_DECAY, 'v30：0.05→0.002，情绪一年不被剥光');
  assert.equal(DEFAULT_FORGETTING_CONFIG.flashDecayFactor, SPEC.FLASH_DECAY_FACTOR,
    '两条衰减路径必须同值，否则同一条记录白天夜里有两个 λ');
});

test('λ0 单一来源：睡眠巩固不再自带一份', () => {
  assert.equal(DEFAULT_CONSOLIDATION_CONFIG.lambda0, DEFAULT_FORGETTING_CONFIG.lambda0,
    'consolidation.lambda0 必须跟 forgetting 同源（曾经各写 0.02/0.01）');
  assert.equal(DEFAULT_MEMORY_CARD_CONFIG.consolidation.lambda0, DEFAULT_FORGETTING_CONFIG.lambda0,
    '记忆卡壳里的 consolidation 默认值也必须同源');
  assert.equal(DEFAULT_MEMORY_CARD_CONFIG.forgetting.lambda0, DEFAULT_FORGETTING_CONFIG.lambda0);
});
