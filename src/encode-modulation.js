/**
 * encode-modulation.js — 边④：身份 + 好感 → 三维编码（A/I/R）。
 *
 * 设计意图（用户 2026-12-03）：同样一句话，来自不同的人，编码强度不同：
 *   · 亲近且好感高 → R↑（关联度）→ W0↑ → 记得牢；
 *   · 讨厌/威胁的人 → A↑（唤醒）→ 注意抓取强；
 *   · 陌生人 → I/R 低 → 弱记忆。
 *
 * 纯函数：只调「编码期」的三维（A/I/R），不动情绪本体、不写记忆。
 * 关系档位 0..4（陌生→自己人），好感 -1..1（与 liking.netOf 同向）。
 */
export const ENCODE_MODULATION_VERSION = 1;

export const DEFAULT_ENCODE_MODULATION = Object.freeze({
  rRelation: 0.2,  // 关系越近，R 加成系数
  rLiking: 0.2,    // 好感越正，R 加成系数
  aThreat: 0.3,    // 负好感越强，A 加成系数
});

const clamp01 = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
};
const round = (v) => Math.round(v * 1000) / 1000;

/**
 * 按身份 + 好感调制三维。
 * @param {object} emotion { A, I, R }（也兼容 eArousal/eIntensity/eRelevance）
 * @param {number} relationTier 0..4
 * @param {number} likingNet -1..1
 */
export function modulateEmotionByRelation({ emotion = {}, relationTier = 0, likingNet = 0, weights = DEFAULT_ENCODE_MODULATION } = {}) {
  const A = clamp01(emotion.A ?? emotion.eArousal);
  const I = clamp01(emotion.I ?? emotion.eIntensity);
  const R = clamp01(emotion.R ?? emotion.eRelevance);
  const w = { ...DEFAULT_ENCODE_MODULATION, ...(weights && typeof weights === 'object' ? weights : {}) };
  const tier = clamp01(relationTier / 4);
  const like = Math.min(1, Math.max(-1, Number(likingNet) || 0));
  const R2 = clamp01(R + w.rRelation * tier + w.rLiking * Math.max(0, like));
  const A2 = clamp01(A + w.aThreat * Math.max(0, -like));
  return {
    A: round(A2), I: round(I), R: round(R2),
    original: { A: round(A), I: round(I), R: round(R) },
    boost: { relation: round(w.rRelation * tier), liking: round(w.rLiking * Math.max(0, like)), threat: round(w.aThreat * Math.max(0, -like)) },
  };
}
