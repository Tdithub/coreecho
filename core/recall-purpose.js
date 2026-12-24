/**
 * recall-purpose.js —— 回想目的性（设计稿 v38：同一池记忆，目的不同、想起的不同）
 *
 * 定位：检索链上的「top-down 目的偏置」。已有检索（recall-rerank 的 localScoreOf / vector 的
 * scoreVectorHits）给出自底向上的相似度/重要度/近因分数；本模块在其上按「目的」再加一层
 * 偏置再排序——回答时想起相关又重要的，决策时想起风险大的，调节情绪时想起正面的，等等。
 *
 * 纯函数、零 IO：入参是已经打好基础分的候选（candidates），返回按目的重排后的候选数组。
 * 目的只「引导」排序，不写存储、不删记录——与「计算是引导不是锁」一致。
 */

import { modulatePurposeConfig } from './stance.js?rev=20261224-v51-correction-note-retry';
import { supersededMemoryIds } from './correction-state.js?rev=20261224-v51-correction-note-retry';

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);
const clamp11 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(-1, Number(v))) : 0);

export const RECALL_PURPOSES = Object.freeze(['answer', 'decide', 'predict', 'regulate', 'plan']);

/**
 * 每个目的的 top-down 权重（importance / risk / recency / positive / confidence /
 * care 关怀 / creative 创造）。数值是相对权重，只影响排序，不影响绝对值。
 */
/**
 * 从一条消息猜「这次想起记忆是要干什么」——纯规则、零模型、确定性。
 *
 * 为什么要猜：宿主（bridge）拿到的只有用户这句话，没有显式的 purpose 参数；
 * 而 recallFor 需要目的才能加 top-down 偏置。猜错的代价只是排序偏一点，
 * 所以宁可要一把简单可读的尺子，也不要为了这点偏置去调一次模型。
 * 顺序即优先级：情绪求助 > 决策 > 预测 > 计划 > 回答（默认）。
 *
 * @param {string} text 用户这句话
 * @returns {{purpose: string, reason: string}} purpose ∈ RECALL_PURPOSES
 */
export function inferPurpose(text = '') {
  const t = String(text ?? '').trim();
  if (!t) return { purpose: 'answer', reason: 'empty' };
  // regulate：对方在难受/求安慰——这时候该想起「让 ta 好受过的」而不是「最相关的」。
  //   「你难过吗」是在问对方感受，不是在求助，所以要先排掉纯疑问的写法。
  if (/(别|不要)(难过|伤心|不开心)|我[^，。！？,.!?]{0,6}(难过|难受|累了|好累|很累|烦|委屈|害怕|焦虑|不开心|想哭|想死)/.test(t)
    || /(安慰|抱抱|陪我|陪陪|哄哄|心疼)(我|一下|吧|呗|嘛|$)/.test(t)
    || /(压力(好|很|太)?大|撑不住|熬不住|崩溃|emo)/.test(t)) {
    return { purpose: 'regulate', reason: 'keyword:distress' };
  }
  // decide：在若干个选项里挑，需要想起「以前踩过的坑 / 偏好 / 后果」。
  if (/(要不要|该不该|值不值|划不划算|选哪|哪个(好|合适|更)|是做还是|去还是不去|决定)/.test(t)
    || /(可以吗|行不行|能不能(买|去|做|换|辞|搬|试))/.test(t)) {
    return { purpose: 'decide', reason: 'keyword:choice' };
  }
  // predict：问未来会怎样，靠近因与因果链。
  if (/(会不会|会怎样|会怎么|多久(才|能|会)|什么时候(能|会|才)|以后(会|能)|将来|预测|估计(会|能))/.test(t)) {
    return { purpose: 'predict', reason: 'keyword:future' };
  }
  // plan：安排下一步，靠可信度与创造性的组合。
  if (/(计划|打算|安排|准备(做|去|怎么)|怎么办|怎么搞|下一步|第一步|步骤|流程|日程|规划)/.test(t)
    || /(明天|后天|下周|下个月|今年|年底)(要|该|去|做|怎么)/.test(t)) {
    return { purpose: 'plan', reason: 'keyword:plan' };
  }
  return { purpose: 'answer', reason: 'default' };
}

export const DEFAULT_PURPOSE_CONFIG = Object.freeze({
  answer:   Object.freeze({ importance: 1.0, risk: 0.0, recency: 0.2, positive: 0.0, confidence: 0.1, care: 0.0, creative: 0.0 }),
  decide:   Object.freeze({ importance: 0.2, risk: 1.0, recency: 0.0, positive: 0.0, confidence: 0.3, care: 0.2, creative: 0.0 }),
  predict:  Object.freeze({ importance: 0.0, risk: 0.0, recency: 1.0, positive: 0.0, confidence: 0.0, care: 0.0, creative: 0.2 }),
  regulate: Object.freeze({ importance: 0.0, risk: 0.0, recency: 0.1, positive: 1.0, confidence: 0.0, care: 0.5, creative: 0.0 }),
  plan:     Object.freeze({ importance: 0.2, risk: 0.0, recency: 0.0, positive: 0.0, confidence: 1.0, care: 0.2, creative: 0.5 }),
});

/**
 * 单条候选在某目的下的偏置值。
 * @param {string} purpose answer/decide/predict/regulate/plan
 * @param {object} rec 候选（兼容记忆卡字段 eValencePos/eValenceNeg/importance/confidence/weight/recency）
 * @param {object} cfg 目的权重表
 * @returns {number} 偏置（非负，越大越该被这个目的想起）
 */
export function purposeBias(purpose, rec, cfg = DEFAULT_PURPOSE_CONFIG) {
  const w = (cfg && cfg[purpose]) || DEFAULT_PURPOSE_CONFIG.answer;
  const rawImportance = Number(rec?.importance ?? rec?.weight ?? 0);
  const importance = clamp01((Number.isFinite(rawImportance) ? rawImportance : 0) / 100);
  const risk = clamp01(Number(rec?.eValenceNeg ?? rec?.vn ?? 0) || 0);        // 风险 = 负效价
  const positive = clamp01(Number(rec?.eValencePos ?? rec?.vp ?? 0) || 0);    // 正面 = 正效价
  const confidence = clamp01(Number(rec?.confidence ?? 1) || 0);
  const recency = clamp01(Number(rec?.recency) || 0);
  const care = clamp01(Number(rec?.care ?? rec?.careSignal ?? 0) || 0);
  const creative = clamp01(Number(rec?.creative ?? rec?.creativeSignal ?? 0) || 0);
  return (Number(w.importance) || 0) * importance
    + (Number(w.risk) || 0) * risk
    + (Number(w.recency) || 0) * recency
    + (Number(w.positive) || 0) * positive
    + (Number(w.confidence) || 0) * confidence
    + (Number(w.care) || 0) * care
    + (Number(w.creative) || 0) * creative;
}

/**
 * 按目的重排候选。
 * 作为「目的偏置层」叠加在基础分之上：combined = base + λ·purposeBias。
 *   · base 取候选的 score 字段（宿主已算好，如 rankVectorMemories 的相似度分）；
 *   · λ 控制目的偏置的强度（默认 0.5 = 目的只是「引导」排序，不盖过基础相关度）；
 *   · 不传 score（缺省 0）时等价于「纯目的重排」（向后兼容）。
 * @param {string} purpose 目的（未知回落 answer）
 * @param {Array} candidates 候选数组（可带 score 字段作基础分）
 * @param {object} cfg 目的权重表
 * @param {object} opts { lambda=0.5, scoreKey='score', stance? }；传 stance 则按角色价值观调制目的权重
 *   [localpatch:liking-feedback-recall] 还可传 { likingNet, kappaLike }：
 *   好感反哺回想（combined += κ·net·valence）——对喜欢的人自动多想他的好、对讨厌的人多想他的坏。
 *   默认 κ=0 时该项恒为 0，行为与旧版完全一致（向后兼容）。
 * @returns {Array} 重排后的候选（不修改入参数组，不修改元素）
 */
export function recallFor(purpose, candidates, cfg = DEFAULT_PURPOSE_CONFIG, opts = {}) {
  const p = RECALL_PURPOSES.includes(purpose) ? purpose : 'answer';
  const lambda = Number.isFinite(Number(opts.lambda)) ? Number(opts.lambda) : 0.5;
  const scoreKey = typeof opts.scoreKey === 'string' ? opts.scoreKey : 'score';
  const effectiveCfg = opts.stance ? modulatePurposeConfig(cfg, opts.stance) : cfg;
  // [localpatch:liking-feedback-recall] 好感反哺回想项：
  //   · net 是对回想对象的好感（-1 讨厌 ~ +1 喜欢）；valence 是这条记忆的净效价（正效价−负效价）。
  //   · κ·net·valence：喜欢(net>0)时正面记忆加分、负面减分；讨厌(net<0)时反之。
  //   · κ=0（默认）该项为 0，不影响排序——只有显式传 kappaLike>0 才启用。
  const likingNet = clamp11(opts.likingNet);
  const kappaLike = Number.isFinite(Number(opts.kappaLike)) ? Math.max(0, Number(opts.kappaLike)) : 0;
  const valOf = (rec) => clamp11((Number(rec?.eValencePos ?? rec?.vp ?? 0) || 0) - (Number(rec?.eValenceNeg ?? rec?.vn ?? 0) || 0));
  const input = Array.isArray(candidates) ? candidates : [];
  const supersededIds = supersededMemoryIds(input);
  const current = input.filter((record) => !supersededIds.has(String(record?.id ?? '').trim())
    && !(Number(record?.correctedAt) > 0)
    && !(Array.isArray(record?.corrections) && record.corrections.length > 0));
  return current
    .map((rec) => {
      const base = Number(rec?.[scoreKey]) || 0;   // 基础分（宿主已算好）
      const bias = purposeBias(p, rec, effectiveCfg);
      const likingBias = kappaLike * likingNet * valOf(rec);
      return { rec, combined: base + lambda * bias + likingBias };
    })
    .sort((a, b) => b.combined - a.combined)
    .map((x) => x.rec);
}
