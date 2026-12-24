// [localpatch:brainline] 脑线入口：单条事件打标（纯函数，零 IO）。
// 设计见 docs/BRAINLINE-SKELETON.md §1。Python v18 §18 perceive 的正式落点。
//
// 三条约束（骨架 §1 / §4.1）：
//   · 纯函数：不读盘、不写盘、不 import memory-card.js（会踩 test-core-rev-sync 的 ?rev= 双实例坑）；
//     情绪由调用方传进来。
//   · 只打标、不取舍：perceive 说「这条有多重要」（salience 标量），
//     丢不丢由 brainline 决定。
//   · 原文先过脱敏闸门（与 shadow 同口径），severe 命中 text 置空仍往下走——事件本身要留痕。

import { normalizeEnvelope } from './core-contract.js?rev=20261224-v51-correction-note-retry';
import { sanitizeText } from '../core/support/privacy.js';
import { textSimilarity } from './associative-network.js?rev=20261224-v51-correction-note-retry';

export const PERCEIVE_VERSION = 1;

// ── v21 感知层参数（对齐 emotion_memory_system(2).py §17 参数表 py:518-523,532）──
// 感知侧 salience 构成权重（py:1046 `salience = W_N·novelty + W_S·surprise + W_I·em.I + W_R·R`）。
export const W_NOVELTY = 0.3;    // py:519
export const W_SURPRISE = 0.3;   // py:520
export const W_INTENSITY = 0.2;  // py:521
export const W_RELEVANCE = 0.2;  // py:522
// 显著性门控阈值（py:1048 `if gate and salience < SALIENCE_THETA: return None`）。
// 本实现默认 gate=false：低于阈值只标 low，丢不丢由 brainline 取舍（见下）。
export const SALIENCE_THETA = 0.4; // py:518
// 工作记忆容量（py:523；py:1085 push_wm 超容挤出最早一条）。
// 【预留】JS 链路 perceive→brainline 之间没有独立 WM 阶段（brainline 是 3 天滚动账本，
// 容量由 maxEvents 管），此常量只导出备查，当前不生效。
export const WM_CAPACITY = 5;
// 滑动信息流容量（py:532；py:1136 flow_in 超容 pop 最早一条）。
// 【预留】SENSORY 流同样没有独立落点，导出备查，当前不生效。
export const SENSORY_CAP = 4;

/** Python v18 §18 四因子默认权重（= 上方 v21 常量）。显著性内部合成，不含流/情境/好感——那三个要历史，归 brainline。 */
export const DEFAULT_PERCEIVE_CONFIG = Object.freeze({
  novelty: W_NOVELTY,
  surprise: W_SURPRISE,
  intensity: W_INTENSITY,
  relevance: W_RELEVANCE,
  salienceTheta: SALIENCE_THETA, // 低于此值标 low，但不丢——丢不丢由 brainline 决定
  maxChars: 400,      // 与 shadow 观测同口径的硬截
});

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);
const pickLabel = (e) => {
  const raw = (typeof e.label === 'string' && e.label) ? e.label : (typeof e.eLabel === 'string' ? e.eLabel : '中性');
  return raw || '中性';
};

function normalizeConfig(input = {}) {
  const c = input && typeof input === 'object' ? input : {};
  const d = DEFAULT_PERCEIVE_CONFIG;
  const out = {};
  for (const key of ['novelty', 'surprise', 'intensity', 'relevance']) {
    out[key] = clamp01(Number.isFinite(Number(c[key])) ? Number(c[key]) : d[key]);
  }
  out.salienceTheta = clamp01(Number.isFinite(Number(c.salienceTheta)) ? Number(c.salienceTheta) : d.salienceTheta);
  out.maxChars = Number.isFinite(Number(c.maxChars)) && Number(c.maxChars) > 0 ? Math.round(Number(c.maxChars)) : d.maxChars;
  // 权重和为 0 时兜底回默认，否则 salience 恒 0（静默失效，违反 AGENTS §1.7）
  const sum = out.novelty + out.surprise + out.intensity + out.relevance;
  if (sum === 0) Object.assign(out, { novelty: d.novelty, surprise: d.surprise, intensity: d.intensity, relevance: d.relevance });
  return out;
}

/** 归一化调用方传来的情绪：缺字段按 0，label 缺省中性。不 import memory-card，纯形状收敛。 */
function normalizeEmotion(input) {
  const e = input && typeof input === 'object' ? input : {};
  const num = (v) => clamp01(v);
  // V 是有符号效价（Vpos−Vneg ∈ [−1,1]），不能 clamp01 钳成非负——否则负性记忆全变中性。
  const numSigned = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(-1, Number(v))) : 0);
  const Vpos = num(e.Vpos ?? e.eValencePos ?? 0);
  const Vneg = num(e.Vneg ?? e.eValenceNeg ?? 0);
  return {
    V: numSigned(e.V ?? (Vpos - Vneg)),
    Vpos,
    Vneg,
    A: num(e.A ?? e.eArousal ?? 0),
    I: num(e.I ?? e.eIntensity ?? 0),
    R: num(e.R ?? e.eRelevance ?? 0),
    C: num(e.C ?? e.eControl ?? 1),
    label: pickLabel(e),
    source: typeof e.source === 'string' && e.source ? e.source : 'caller',
  };
}

/**
 * 单条事件打标。纯函数：不读盘、不写盘、不看时钟以外的全局状态。
 *
 * @param {object} raw  原始入站（surface/kind/venue/who/relation/text/context/ts）
 * @param {object} [opts]
 * @param {object} [opts.emotion]  调用方已算好的情绪（memory-card 的 ruleEmotion 产物）；
 *                                 不传则各项按 0——**perceive 不 import memory-card**
 * @param {object} [opts.history]  { recentTexts: string[], lastRetrieved?: object[] }
 *                                 用于算新异度与意外度；空则两因子记 0
 * @param {object} [opts.config]
 * @param {function} [opts.now]
 * @returns {Readonly<object>} {version, envelope, emotion, factors, salience, low, dropped, reason}
 */
export function perceive(raw, opts = {}) {
  const { emotion: emotionIn, history = {}, config = {}, now = Date.now } = opts;
  const cfg = normalizeConfig(config);

  // 1. 信封收敛：缺 surface 抛 CoreContractError（沿用契约，不吞）
  //    normalizeEnvelope 已冻结；我们在它的基础上做脱敏覆盖，不动入参。
  const base = normalizeEnvelope(raw);
  const textRaw = typeof base.text === 'string' ? base.text : '';

  // 2. 脱敏闸门：severe 命中 → dropped，text 置空仍往下走
  const safe = sanitizeText(textRaw, { dropUnsafeLines: true, maxChars: cfg.maxChars });
  const envelope = Object.freeze({ ...base, text: safe.text, textDropped: !safe.ok, dropReason: safe.reason || '' });

  // 3. 四因子（仿真沿用 associative-network 的 bigram Dice，零网络零延迟）
  const emotion = normalizeEmotion(emotionIn);
  const recent = Array.isArray(history.recentTexts) ? history.recentTexts : [];
  const lastRetrieved = Array.isArray(history.lastRetrieved) ? history.lastRetrieved : [];
  let novelty = 0;
  if (safe.ok && textRaw.trim()) {
    let maxSim = 0;
    for (const t of recent) {
      const sim = textSimilarity(textRaw, typeof t === 'string' ? t : (t?.text ?? ''));
      if (sim > maxSim) maxSim = sim;
    }
    novelty = clamp01(1 - maxSim);
  }
  // surprise = 与「最近检索过的记忆」的效价跳变；用 e 的数值差算（与 eLabel 无关）
  let surprise = 0;
  if (lastRetrieved.length) {
    const vNow = emotion.Vpos - emotion.Vneg;
    let maxJump = 0;
    for (const m of lastRetrieved) {
      const mv = Number(m?.V ?? ((Number(m?.eValencePos) || 0) - (Number(m?.eValenceNeg) || 0)));
      if (Number.isFinite(mv)) maxJump = Math.max(maxJump, Math.abs(vNow - mv));
    }
    surprise = clamp01(maxJump);
  }
  const intensity = emotion.I;
  const relevance = emotion.R;
  const factors = Object.freeze({
    novelty: round(novelty),
    surprise: round(surprise),
    intensity: round(intensity),
    relevance: round(relevance),
  });

  // 4. salience = Σ w·f，标量，不做取舍
  const salience = round(
    cfg.novelty * novelty + cfg.surprise * surprise + cfg.intensity * intensity + cfg.relevance * relevance,
  );

  return Object.freeze({
    version: PERCEIVE_VERSION,
    envelope,
    emotion: Object.freeze(emotion),
    factors,
    salience,
    low: salience < cfg.salienceTheta,
    dropped: !safe.ok,
    reason: safe.reason || '',
    ts: Number.isFinite(Number(base.ts)) ? Number(base.ts) : now(),
  });
}

const round = (v) => Math.round(clamp01(v) * 10000) / 10000;
