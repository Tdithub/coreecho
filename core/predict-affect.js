/**
 * CoreEcho · 情绪预测 + 趋近/回避决策（输出端，大纲 §14.2 / §15.2）
 *
 * 定位：把「亲历情绪」变成一个可被任何表面（QQ / B站 / 桌宠 / 未来插件）import 的
 *   核心 API。输入 cue（眼下要面对的情境）+ 记忆卡记录，输出：
 *     · 预测情绪 (V⁺, V⁻, I)：检索到的相关记忆按 W×confidence 加权聚合；
 *     · 趋近倾向 approach ∈ [0,1]：由 label 的回避动机（Avo）推得，1−加权平均 Avo；
 *     · 证据列表 evidence：每条带 text / knowledgeSource / confidence / weight / 效价，可审计。
 *
 * 设计原则（用户「亲历情绪是核心、数据是引导不是锁」）：
 *   · 「亲历」落地在 W×confidence 加权——主人亲口(owner 0.95)、亲历(experience 0.9)权重高，
 *     转述(social 0.8) / 推断(inference 0.85)权重低，故「她真正经历过、被亲口说过的事」主导倾向；
 *   · 「引导不是锁」落地在输出形态——给出连续倾向 approach + 软标签 action + 证据，
 *     不替她拍板；证据里每条都带来源与置信度，她能看见「我为什么会有这个感觉」，也能基于当下推翻。
 *
 * 纯函数、零 IO、默认关（enabled:false，由调用方传 config）。
 */

import { netOf, haloAdjust, approachWithLiking } from './liking.js?rev=20261224-v51-correction-note-retry';
import { currentMemoryRecords } from './correction-state.js?rev=20261224-v51-correction-note-retry';
// [localpatch:novelty-split] 候选排序的新颖度折扣只该有一处实现（core/weight-effects.js 的 retrievalScore），
// 这里不再手写 weight×satiationScale —— 2026-12-07 之前两份实现，一份是死的（retrievalScore 零调用）。
import { satiationShareOf } from './weight-effects.js?rev=20261224-v51-correction-note-retry';

// v3：[localpatch:core-evidence-gate] 结果多 affectMass（带情绪分量的权重占比），
//     且 decide() 不再把「没有证据」当成「趋近」。形状变了就 +1（见 docs/cases 版本号老规矩）。
export const PREDICT_AFFECT_VERSION = 3;

/**
 * [localpatch:v19-alignment] §3.3 七细标签回避动机 Avo（设计文稿原值，逐项照抄）。
 * 负性越高越回避：fear 0.9 / disgust 1.0 最强，joy 0 最趋近。
 * 中文别名同值，让记忆卡写中文 label 时也查得到；不改数值语义。
 */
export const AVOIDANCE = Object.freeze({
  joy: 0,
  calm: 0.1,
  anger: 0.2,
  sadness: 0.6,
  fear: 0.9,
  disgust: 1,
  surprise: 0.5,
  // 中文别名（与英文同值）
  愉悦: 0,
  平静: 0.1,
  愤怒: 0.2,
  悲伤: 0.6,
  恐惧: 0.9,
  厌恶: 1,
  惊讶: 0.5,
});

/**
 * [localpatch:v19-alignment] §17「情绪动态」EMO_DECAY：七细标签的效价消退率。
 * 负性消退更快（fading affect bias）：fear 0.015 > … > joy 0.003。
 * 与 §3.3 的 g(label) 是两张不同的表——g 是被动衰减 λ 的乘子（在 forgetting-curve.js），
 * 本表是情绪自身（V/A/I）随时间剥离的速率，别混用。中文别名同值。
 */
export const EMO_DECAY = Object.freeze({
  fear: 0.015,
  disgust: 0.012,
  anger: 0.010,
  sadness: 0.008,
  surprise: 0.006,
  calm: 0.004,
  joy: 0.003,
  // 中文别名（与英文同值）
  恐惧: 0.015,
  厌恶: 0.012,
  愤怒: 0.010,
  悲伤: 0.008,
  惊讶: 0.006,
  平静: 0.004,
  愉悦: 0.003,
});

/**
 * §17「唤醒」参数表给的精确系数：A0=0.2 A1=0.5 A2=0.3
 * （文档已给定值，不是经验值；只有文档没给时才需要拍经验值并在注释里写明）。
 */
export const DEFAULT_AROUSAL = Object.freeze({ A0: 0.2, A1: 0.5, A2: 0.3 });

/**
 * CoreEcho 的情绪标签（ruleEmotion 的 label）→ 回避动机 Avo。
 * 保留原六粗档别名（正面/约定/中性/混合/负面/冲突）向后兼容；
 * [localpatch:v19-alignment] 并入 §3.3 七细标签 + 中文别名，使 avoidanceOf('fear') 也查得到。
 */
export const SURF_AVOIDANCE = Object.freeze({
  // 六粗档（CoreEcho 现行 eLabel，值不变）
  正面: 0.0,
  约定: 0.1,
  中性: 0.3,
  混合: 0.5,
  负面: 0.7,
  冲突: 0.9,
  // 七细标签 + 中文别名（v19 原值）
  ...AVOIDANCE,
});

export const DEFAULT_PREDICT_CONFIG = Object.freeze({
  enabled: false,
  topK: 3,
  minSimilarity: 0.15,
  // [localpatch:core-semantic-recall] 语义相关度表（Map<文本归一键, 0..1>）或 null。
  semanticScores: null,
});

function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

/**
 * [localpatch:v19-alignment] 唤醒度 A（§3.2）：
 *   A = clamp(A0 + A1·novelty + A2·surprise, 0, 1)
 * **独立于强度 I** —— I 只进 W，A 只由基线 + 新异度 + 意外度决定。
 * 这样「震惊但平静」（高 surprise/高 A、低 I）不会被判成自相矛盾而丢掉，符合 v19。
 * 默认值取 §17「唤醒 A0=0.2 A1=0.5 A2=0.3」（文档已定精确值）；
 * novelty/surprise 传入前各自钳到 [0,1]，结果再钳一次，保证 A 恒在 [0,1]。
 *
 * @param {{A0?:number, A1?:number, A2?:number, novelty?:number, surprise?:number}} input
 * @returns {number} A ∈ [0,1]
 */
export function arousalOf(input = {}) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const coeff = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
  const A0 = coeff(raw.A0, DEFAULT_AROUSAL.A0);
  const A1 = coeff(raw.A1, DEFAULT_AROUSAL.A1);
  const A2 = coeff(raw.A2, DEFAULT_AROUSAL.A2);
  const novelty = clamp01(raw.novelty);
  const surprise = clamp01(raw.surprise);
  return clamp01(A0 + A1 * novelty + A2 * surprise);
}

/** 收敛预测配置（默认关，只有显式 true 才开）。 */
export function normalizePredictConfig(input) {
  const d = DEFAULT_PREDICT_CONFIG;
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const num = (v, fb, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fb);
  return {
    enabled: raw.enabled === true,
    topK: Math.max(1, Math.min(10, Math.round(num(raw.topK, d.topK, 1, 10)))),
    minSimilarity: num(raw.minSimilarity, d.minSimilarity, 0, 1),
    // [localpatch:core-semantic-recall] 语义相关度表原样透传（Map，调用方构建；
    //   normalize 不复制不校验，避免为 6563 条索引做无谓的深拷贝）。cueRelevance 只读 .get。
    semanticScores: raw.semanticScores instanceof Map ? raw.semanticScores : null,
  };
}

/** label → 回避动机；未知 label 走中性 0.3（不偏袒趋近也不偏袒回避）。 */
export function avoidanceOf(label) {
  return SURF_AVOIDANCE[label] ?? 0.3;
}

/** 提取字符串的二字 bigram 集合（去重，无大小写）。 */
function bigramsOf(str) {
  const t = String(str ?? '').toLowerCase();
  const set = new Set();
  for (let i = 0; i + 1 < t.length; i += 1) set.add(t.slice(i, i + 2));
  return set;
}

/**
 * [localpatch:core-semantic-recall] 文本归一键：与 vector-memory / bridge 侧完全一致的算法
 * （去所有空白后取前 60 字）。语义相关度表就是这个键 → score，卡内记录的 text 也用它对齐，
 * 这样向量索引条目（id 是 vm_…）和卡记录（id 是 mem_…）不必同源也能对上（实测命中 98.9%）。
 */
export function semanticKeyOf(text) {
  return String(text ?? '').replace(/\s+/g, '').slice(0, 60);
}

/**
 * 线索相关度：cue 的二字 bigram 有多少出现在记录 text/title 里（包含率，不对称）。
 *   · 短 cue（如「火锅」）只要词在记录里出现 → 包含率 1；
 *   · 长 cue 部分命中 → 部分包含率；单字符 cue → 字符包含；
 *   · cue 为空 → 自由回忆（返回 1）。
 * 包含率低于门槛 → 0（不相关）。
 *
 * [localpatch:core-semantic-recall] cfg.semanticScores 给了 Map 时，取
 *   rel = max(字面包含率, 语义分)。
 * 为什么取 max 而不是加权：两者是「同一件事的两种测法」，字面命中说明确实提到过（强证据），
 *   语义命中说明意思相近但换了说法（弱证据但覆盖换词场景）；取 max 保证任何一边看出来的
 *   相关都能进池，不会因为另一边为 0 被抹掉。字面仍优先（同分时 bigram 天然更高）。
 *   语义分为 0（Map 里没有这条）等价于只听字面，完全向后兼容。
 */
export function cueRelevance(cue, record, cfg = DEFAULT_PREDICT_CONFIG) {
  const q = String(cue ?? '').trim();
  if (!q) return 1;
  const hay = `${String(record?.text ?? '')} ${String(record?.title ?? '')}`;
  const qBigrams = bigramsOf(q);
  let score;
  if (qBigrams.size === 0) {
    score = hay.includes(q[0]) ? 1 : 0;
  } else {
    const hayBigrams = bigramsOf(hay);
    let hit = 0;
    for (const g of qBigrams) if (hayBigrams.has(g)) hit += 1;
    score = hit / qBigrams.size;
  }
  const sem = cfg?.semanticScores;
  if (sem && typeof sem.get === 'function') {
    const s = Number(sem.get(semanticKeyOf(record?.text)));
    if (Number.isFinite(s) && s > score) score = Math.min(1, Math.max(0, s));
  }
  const threshold = cfg.minSimilarity ?? 0.15;
  return score >= threshold ? score : 0;
}

/** 一条记忆的 W×confidence（亲历加权核心）；confidence 缺失按 1（不降权）。 */
export function livedWeight(record) {
  const w = Number(record?.weight) || 0;
  const c = Number.isFinite(Number(record?.confidence)) ? clamp01(record.confidence) : 1;
  return Math.max(w * c, 1e-6);
}

/**
 * §14.2 predict_affect(cue)：记忆 → 情绪预测 + 证据。
 * 返回 { Vp, Vn, I, approach, evidence, count, likingNet, affectMass }。
 *   · affectMass ∈ [0,1]：[localpatch:core-evidence-gate] 召回证据里**带情绪分量**的那部分
 *     占全部权重的比例（Σ lw[vp+vn>0] / total）。为什么不只看 count：召回得到旧事不等于
 *     那件事有情绪标注——没有 eValencePos/eValenceNeg/eIntensity 的记录会给出 Vp=Vn=0，那时「有证据」和
 *     「没证据」在数值上无法区分，而结论却差一个数量级（见 case 2026-12-06）。
 *   · 检索：按 cue 相关度（自由回忆时按权重）取 topK 条非 forgotten 记忆；
 *   · 聚合：每条按 livedWeight = W×confidence 加权，情绪量取双效价/强度；
 *   · approach = 1 − 加权平均 Avo(label)；
 *   · [localpatch:liking-feedback] 通路③光环/尖角：给了 opts.likingIndex 时，每条记忆的
 *     效价先按「所属对象的好感 net」偏置解读（喜欢的人的坏事记轻、讨厌的人的好事记轻），
 *     再聚合；原始 V 不动（读取期偏置，见 liking.js 顶部说明）。
 *
 * @param {object} opts { likingIndex?: Map|null, halo?: number }
 */
export function predictAffect(cue, records, cfgInput = {}, opts = {}) {
  const cfg = normalizePredictConfig(cfgInput);
  const likeIndex = opts?.likingIndex ?? null;
  const halo = Number.isFinite(Number(opts?.halo)) ? clamp01(opts.halo) : 0;
  const list = currentMemoryRecords(records).filter((r) => r && r.clarity !== 'forgotten');
  if (!list.length) {
    return { Vp: 0, Vn: 0, I: 0, approach: 0.5, evidence: [], count: 0, likingNet: 0, affectMass: 0 };
  }
  const hasCue = String(cue ?? '').trim().length > 0;
  const scored = list.map((rec) => ({ rec, rel: hasCue ? cueRelevance(cue, rec, cfg) : 1 }));
  // 有 cue 时先按相关度×权重排序，再过滤掉完全不相关的（rel=0）；无 cue 时纯按权重。
  // [localpatch:novelty-split] 排序 = livedWeight（重要度×置信）× 新颖度折扣 × 相关度。
  // 新颖度折扣只走 core/weight-effects.js 的 satiationShareOf（唯一实现，别处不再手写乘法）；
  // 聚合仍用 livedWeight —— 新颖度只影响「取哪些」，不影响「贡献多大」。
  scored.sort((a, b) => {
    const wa = livedWeight(a.rec) * satiationShareOf(a.rec) * (a.rel || 0);
    const wb = livedWeight(b.rec) * satiationShareOf(b.rec) * (b.rel || 0);
    if (wb !== wa) return wb - wa;
    return (Number(b.rec.weight) || 0) - (Number(a.rec.weight) || 0);
  });
  const picked = scored.filter((s) => s.rel > 0).slice(0, cfg.topK);
  if (!picked.length) {
    return { Vp: 0, Vn: 0, I: 0, approach: 0.5, evidence: [], count: 0, likingNet: 0, affectMass: 0 };
  }
  let total = 0;
  let vpSum = 0;
  let vnSum = 0;
  let iSum = 0;
  let avoSum = 0;
  let netSum = 0;
  let affMassSum = 0; // 带情绪分量的权重和（affectMass 的分子）
  const evidence = picked.map(({ rec }) => {
    const lw = livedWeight(rec);
    const net = netOf(likeIndex, rec);
    // 通路③光环/尖角（读取期）：只在算出 net 时才偏置，halo=0 等价于不启用。
    const { vp, vn } = halo > 0 && net !== 0
      ? haloAdjust(rec.eValencePos, rec.eValenceNeg, net, halo)
      : { vp: clamp01(rec.eValencePos), vn: clamp01(rec.eValenceNeg) };
    total += lw;
    vpSum += lw * vp;
    vnSum += lw * vn;
    iSum += lw * clamp01(rec.eIntensity);
    avoSum += lw * avoidanceOf(rec.eLabel);
    netSum += lw * net;
    // 「这条记忆到底有没有情绪」看的是调完光环之后的 vp/vn：两者皆 0 = 只有事实、没有分量。
    if (vp > 0 || vn > 0) affMassSum += lw;
    return {
      id: rec.id,
      text: String(rec.text ?? '').slice(0, 120),
      knowledgeSource: rec.knowledgeSource ?? '',
      confidence: Number.isFinite(Number(rec.confidence)) ? clamp01(rec.confidence) : 1,
      weight: Number(rec.weight) || 0,
      valence: clamp01(rec.eValencePos) - clamp01(rec.eValenceNeg),
      label: rec.eLabel ?? '',
      clarity: rec.clarity ?? '',
      likingNet: net,
    };
  });
  if (total <= 1e-6) {
    return { Vp: 0, Vn: 0, I: 0, approach: 0.5, evidence: [], count: 0, likingNet: 0, affectMass: 0 };
  }
  const round4 = (v) => Math.round(v * 10000) / 10000;
  return {
    Vp: round4(vpSum / total),
    Vn: round4(vnSum / total),
    I: round4(iSum / total),
    approach: round4(1 - avoSum / total),
    evidence,
    count: evidence.length,
    // 证据里那些「关于谁」的好感加权均值：这件事平均牵扯到多喜欢/多讨厌的人。
    likingNet: round4(netSum / total),
    // 带情绪分量的权重占比：0 = 召回到了旧事但都没情绪，决策层据此判「不表态」。
    affectMass: round4(affMassSum / total),
  };
}

/**
 * §14.2 decide：由预测情绪与趋近倾向给出 趋近 / 回避 / 观望。
 * 大纲原逻辑：Vn>Vp 且 approach<0.5 → 回避；Vp≥Vn → 趋近；其余（负面但不回避）→ 观望。
 *
 * [localpatch:liking-feedback] 通路②决策偏置：给了 opts.kappaLike 且有 p.likingNet 时，
 * approach 先按好感调整（对喜欢的人更容易趋近、对讨厌的人更容易回避）再判定。
 * 不传 opts 时行为与原来完全一致（向后兼容）。
 *
 * [localpatch:core-evidence-gate] 无证据不表态（2026-12-06）：predictAffect 在「没召回」或
 *   「召回到了但没情绪分量」时给出 Vp=Vn=0，而旧规则 `Vp >= Vn` 对 0>=0 成立 → 一律判「趋近」。
 *   869 条影子实测有 48.4%（421 条）落在这种零证据上，其中 361 条根本没召回任何记忆，
 *   全被写成「想靠近这个人」——那是把「我不知道」渲染成了「我想靠近」。
 *   现在：count<=0 或 affectMass<=0 直接「观望」（不表态也是一种结论）。
 *   兼容：只有 count / affectMass 是**有限数字**时才启用该规则；裸对象（老调用方、宿主、测试）
 *   没有这两个字段时，行为与 v2 逐字一致，不会被静默改判。
 *
 * @param {object} p    { Vp, Vn, approach, likingNet?, count?, affectMass? }
 * @param {object} opts { kappaLike?: number }
 */
export function decide(p, opts = {}) {
  const { Vp = 0, Vn = 0, approach = 0.5, likingNet, count, affectMass } = p ?? {};
  const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const count_ = numOrNull(count);
  const mass = numOrNull(affectMass);
  if (count_ !== null && count_ <= 0) return '观望';
  if (mass !== null && mass <= 0) return '观望';
  let eff = approach;
  const k = Number(opts?.kappaLike);
  if (Number.isFinite(k) && Number.isFinite(Number(likingNet))) {
    eff = approachWithLiking(approach, likingNet, k);
  }
  if (Vn > Vp && eff < 0.5) return '回避';
  if (Vp >= Vn) return '趋近';
  return '观望';
}

/** 便捷：一次拿到预测 + 决策。opts 会同时用于光环（likingIndex/halo）与决策（kappaLike）。 */
export function predictAndDecide(cue, records, cfgInput = {}, opts = {}) {
  const p = predictAffect(cue, records, cfgInput, opts);
  return { ...p, action: decide(p, opts) };
}
