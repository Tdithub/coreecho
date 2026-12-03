/**
 * attention-gate.js — §9 注意力门控（7 因子）：决定一条事件进不进「短期记忆」。
 *
 * 与另外两个「注意」模块区分（别混）：
 *   · src/attend-gate.js —— 「要不要醒」（唤醒门控，direct/quota/gap/fatigue…）；
 *   · src/brainline.js   —— 「醒了优先注意谁」（唤醒优先级 context/liking/threat/priming）；
 *   · 本模块             —— 「这条信息流事件值不值得进短期记忆（WM）」（§9 短时记忆流入口）。
 *
 * 设计稿 §9 原文（精确对齐）：
 *   重要性 = 0.5·显著性 + 0.3·流新异 + 0.2·情绪共振 + 0.15·情景 + 0.15·好感
 *            + 0.1·威胁优先 + 0.1·启动效应
 *   importance ≥ ATTN_THETA → 进短期记忆；否则停留信息流。
 *
 * 7 因子：
 *   显著性(自下而上)   W_N·novelty + W_S·surprise + W_I·I + W_R·R
 *   流新异(自下而上)   1 − max cos(event, 流内事件)
 *   威胁优先(自下而上) em.Vn（负效价无条件抓注意）
 *   情绪共振(自上而下) V⁺·Vcp + V⁻·Vcn
 *   情景(自上而下)     cos(event, ctx)
 *   好感(自上而下)     |net_liking(target)|
 *   启动效应(自上而下) max cos(event, 最近检索记忆)
 *
 * 纯函数、零 IO；相似度默认用 textSimilarity（无向量时退化为文本相似，与全仓库一致）。
 */
import { textSimilarity } from '../core/associative-network.js?rev=20261203-v12-memory';

export const ATTENTION_GATE_VERSION = 1;

export const DEFAULT_ATTENTION_WEIGHTS = Object.freeze({
  salience: 0.5,
  streamNovelty: 0.3,
  emotionResonance: 0.2,
  context: 0.15,
  liking: 0.15,
  threat: 0.1,
  priming: 0.1,
  // 显著性内部系数（W_N/W_S/W_I/W_R）
  wNovelty: 0.25,
  wSurprise: 0.25,
  wIntensity: 0.3,
  wRelevance: 0.2,
});

export const DEFAULT_ATTN_THETA = 0.5;

const clamp01 = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
};

const textOf = (item) => String(item?.text ?? item?.vec ?? '');

/** 计算 7 个因子。similarity 可注入（默认 textSimilarity）。 */
export function attentionFactors({ event = {}, stream = [], V_cur = 0, Vcp = 0, Vcn = 0, ctx = '', likingNet = 0, recent = [], similarity } = {}) {
  const w = DEFAULT_ATTENTION_WEIGHTS;
  const sim = typeof similarity === 'function' ? similarity : textSimilarity;
  const text = textOf(event);
  const Vp = clamp01(event.Vp ?? event.eValencePos);
  const Vn = clamp01(event.Vn ?? event.eValenceNeg);
  const vcp = clamp01(V_cur > 0 ? V_cur : Vcp);
  const vcn = clamp01(V_cur < 0 ? -V_cur : Vcn);

  const salience = w.wNovelty * clamp01(event.novelty)
    + w.wSurprise * clamp01(event.surprise ?? event.eSurprise)
    + w.wIntensity * clamp01(event.I ?? event.eIntensity)
    + w.wRelevance * clamp01(event.R ?? event.eRelevance);
  const streamSims = stream.map((s) => sim(text, textOf(s)));
  const streamNovelty = 1 - Math.max(0, ...streamSims);
  const threat = Vn;
  const emotionResonance = Vp * vcp + Vn * vcn;
  const context = ctx ? sim(text, String(ctx)) : 0;
  const liking = Math.abs(Number(likingNet) || 0);
  const recentSims = recent.map((m) => sim(text, textOf(m)));
  const priming = recentSims.length ? Math.max(...recentSims) : 0;
  return { salience, streamNovelty, threat, emotionResonance, context, liking, priming };
}

/** 加权求和得到「重要性」。 */
export function attentionImportance(factors, weights = DEFAULT_ATTENTION_WEIGHTS) {
  const w = { ...DEFAULT_ATTENTION_WEIGHTS, ...(weights && typeof weights === 'object' ? weights : {}) };
  return w.salience * (factors.salience ?? 0)
    + w.streamNovelty * (factors.streamNovelty ?? 0)
    + w.emotionResonance * (factors.emotionResonance ?? 0)
    + w.context * (factors.context ?? 0)
    + w.liking * (factors.liking ?? 0)
    + w.threat * (factors.threat ?? 0)
    + w.priming * (factors.priming ?? 0);
}

/** 一站式：算 7 因子 → 加权重要性 → 是否进短期记忆。 */
export function attentionGate(input, { theta = DEFAULT_ATTN_THETA, weights = DEFAULT_ATTENTION_WEIGHTS } = {}) {
  const factors = attentionFactors(input);
  const importance = attentionImportance(factors, weights);
  return { importance, factors, attended: importance >= Number(theta) };
}
