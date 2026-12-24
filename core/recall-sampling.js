// [localpatch:recall-sampling] v19 §7.4 / §7.5：检索的「无放回抽样」与「熟悉度门槛」。
//
// 为什么要有它：现在的检索是「算完分 → 降序取 top-K」，两个毛病：
//   1. 同一句话问两遍，浮上来的永远是同一批记忆（确定性 + 分数接近时顺序由下标决定），
//      人不是这么回忆的；设计稿 §7.4 要求按 softmax(score) 混合探索噪声后**无放回**抽 K 条，
//      让「第二相关的」也有机会浮上来，但高分的仍然明显更容易被抽中。
//   2. 池子里根本没有相关记忆时，top-K 也照样硬塞 K 条 —— 这就是「硬编细节」的来源。
//      设计稿 §7.5 要求先算 familiarity（线索与池子的最高相似度），低于阈值就直接返回空，
//      让上层如实说「想不起来」，而不是拿不相关的旧事凑数。
//
// 这个文件是**纯函数**，没有 IO、不读配置、不碰 state：抽样随机源由调用方注入（rng），
// 单测才能钉死结果；config 的收口也只做值域夹取，真正的开关读取留在 bridge/memory-card。
//
// 刻意没做的：不给 ε 做「按条数自适应」、不做温度退火、不在这里做最终渲染/排序 ——
// 抽样只决定「谁进来」，排序与注入格式仍由 recall-rerank / memory-card 负责。

import { textSimilarity } from './associative-network.js?rev=20261224-v51-correction-note-retry';

/** 熟悉度门槛：低于它的候选池视为「线索没对上」，直接返回空（§7.5，FAM_THETA）。 */
export const FAM_THETA = 0.3;

/** 抽样默认值。enabled 默认 false：不接线时行为与旧版完全一致（确定性 top-K）。 */
export const DEFAULT_SAMPLING = Object.freeze({
  epsilon: 0.05,
  topK: 8,
  temperature: 1.0,
  enabled: false,
});

const EPSILON_MIN = 0;
const EPSILON_MAX = 1;
const TOPK_MIN = 1;
const TOPK_MAX = 50;
/** 抽 u∈[0,1) 时把 1 挡在外面，避免 u 正好落在累积和末端导致 off-by-one。 */
const U_CEIL = 0.9999999999;

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? clamp(n, 0, 1) : 0;
}

function uniformProbs(n) {
  if (n <= 0) return [];
  return new Array(n).fill(1 / n);
}

/** 把任意 rng 输出收进 [0, U_CEIL)；rng 坏了（NaN/undefined）时退化成 0，不让抽样抛错。 */
function drawUnit(rng) {
  let v;
  try {
    v = Number(rng());
  } catch {
    v = 0;
  }
  if (!Number.isFinite(v)) return 0;
  return clamp(v, 0, U_CEIL);
}

function scoreOf(item) {
  // [localpatch:v21-alignment] 调用方可直接给 logit（item.logit）——softmax 应吃 logit 而不是
  //   已乘过滤镜的分数。给了 logit 就用 logit；否则退回 score（旧行为不变）。
  if (item && typeof item === 'object' && Number.isFinite(Number(item.logit))) return Number(item.logit);
  const n = Number(item?.score);
  return Number.isFinite(n) ? n : -Infinity;
}

/** probs 的键：优先用条目自己的 id（审计要对得上），没有/重复就退回下标。 */
function probKey(item, index, taken) {
  const id = item && typeof item === 'object' ? item.id : undefined;
  if (id !== undefined && id !== null && !taken.has(id)) return id;
  const fallback = id !== undefined && id !== null ? `${String(id)}#${index}` : index;
  return fallback;
}

/**
 * 抽样参数收口：坏值一律回默认，epsilon 夹 [0,1]，topK 夹 [1,50] 并取整，temperature 必须 > 0。
 * 缺省（undefined）与显式 null 都算「没给」回默认，但 0 / '' / NaN / 范围外的值走夹取或回默认，
 * 不让 `undefined → 0` 这种隐式转换悄悄把 topK 变成 1。
 * enabled 只认严格的 true（'true' / 1 一律当关），和仓库里其它开关的口径一致。
 */
export function normalizeSamplingConfig(input = {}) {
  const d = DEFAULT_SAMPLING;
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const num = (v, fb, lo, hi) => {
    if (v === undefined || v === null || v === '' || typeof v === 'boolean') return fb;
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, lo, hi) : fb;
  };
  const temperature = raw.temperature === undefined || raw.temperature === null
    ? d.temperature : Number(raw.temperature);
  return {
    epsilon: num(raw.epsilon, d.epsilon, EPSILON_MIN, EPSILON_MAX),
    topK: Math.round(num(raw.topK, d.topK, TOPK_MIN, TOPK_MAX)),
    temperature: Number.isFinite(temperature) && temperature > 0 ? temperature : d.temperature,
    enabled: raw.enabled === true,
  };
}

/**
 * softmax，先减 max 再取指数（§7.4 的数值稳定性要求）：分数整体加到 1e3 也不会溢出。
 * 退化情况（空数组 / 全是 -Infinity / 指数和下溢成 0）返回均匀分布，绝不返回 NaN。
 */
export function softmaxProbs(scores, { temperature = 1 } = {}) {
  const arr = Array.isArray(scores) ? scores : [];
  const n = arr.length;
  if (n === 0) return [];
  const t = Number(temperature);
  const temp = Number.isFinite(t) && t > 0 ? t : 1;
  // 除以 temperature 后再减 max，与 (x-max)/temp 等价，且提前把非有限分踢成 -Infinity。
  const xs = arr.map((v) => {
    const x = Number(v);
    return Number.isFinite(x) ? x / temp : -Infinity;
  });
  let max = -Infinity;
  for (const x of xs) if (x > max) max = x;
  if (!Number.isFinite(max)) return uniformProbs(n);
  const exps = xs.map((x) => (x === -Infinity ? 0 : Math.exp(x - max)));
  let sum = 0;
  for (const e of exps) sum += e;
  if (!Number.isFinite(sum) || sum <= 0) return uniformProbs(n);
  return exps.map((e) => e / sum);
}

/** 探索噪声混合：P' = (1 - ε)·P + ε/N。ε=0 退化成纯 softmax，ε=1 退化成均匀分布。 */
export function mixExploration(probs, epsilon = DEFAULT_SAMPLING.epsilon) {
  const arr = Array.isArray(probs) ? probs : [];
  const n = arr.length;
  if (n === 0) return [];
  const p = arr.map((v) => {
    const x = Number(v);
    return Number.isFinite(x) && x > 0 ? x : 0;
  });
  const e = clamp(Number.isFinite(Number(epsilon)) ? Number(epsilon) : DEFAULT_SAMPLING.epsilon, EPSILON_MIN, EPSILON_MAX);
  const out = p.map((v) => (1 - e) * v + e / n);
  // (1-ε)ΣP + ε 理论上就是 1，这里只把浮点漂移收回来，保证审计时 Σ=1（1e-15 量级）。
  let sum = 0;
  for (const v of out) sum += v;
  if (!Number.isFinite(sum) || sum <= 0) return uniformProbs(n);
  return out.map((v) => v / sum);
}

/**
 * 熟悉度（§7.5）：线索与候选池的最高相似度（取最大值 —— 「有一条对上了」就算对上了）。
 * - 有 similarity 就用 similarity（优先），没有才退回 score；
 * - 两者都按 [0,1] 的相似度量级处理，超出范围夹到边界；
 * - 空数组返回 0；负值/非有限值都夹到 [0,1]。
 *
 * 刻意**不做整池归一化**（min-max / 除以 max）：那会让池子里的最高分恒等于 1，
 * 于是任何池子都能过 FAM_THETA=0.3 这道门槛，§7.5「想不起来」就永远不触发——
 * 即使池子里全是不相关的噪声。score 兜底因此假定调用方给的已经是相似度量级的
 * 分数；若传进来的是 weight 之类的无界原始分（全都 >1），夹到 1 等于「一律放行」，
 * 与旧行为一致但不会静默伪造相关性。需要强制走 score 时用 opts.useScore。
 */
export function familiarityOf(items, { useScore = false } = {}) {
  const arr = Array.isArray(items) ? items : [];
  if (arr.length === 0) return 0;
  let best = 0;
  for (const item of arr) {
    const rawSim = item && typeof item === 'object' ? item.similarity : undefined;
    const sim = Number(rawSim);
    if (!useScore && rawSim !== undefined && rawSim !== null && Number.isFinite(sim)) {
      best = Math.max(best, clamp01(sim));
      continue;
    }
    const rawScore = item && typeof item === 'object' ? item.score : undefined;
    if (rawScore === undefined || rawScore === null || typeof rawScore === 'boolean') continue;
    const sc = Number(rawScore);
    if (Number.isFinite(sc)) best = Math.max(best, clamp01(sc));
  }
  return clamp01(best);
}

/** 门槛判定：familiarity（含）等于 theta 算通过；非有限值一律不放行。 */
export function shouldRecall(familiarity, theta = FAM_THETA) {
  const f = Number(familiarity);
  if (!Number.isFinite(f)) return false;
  const t = Number(theta);
  const limit = Number.isFinite(t) ? t : FAM_THETA;
  return f >= limit;
}

/**
 * 按权重无放回抽 k 条：每步在「剩余候选」上按权重取一个，选中后权重归零并移出。
 * 剩余权重全为 0（ε=0 且 softmax 下溢）时，在剩余里均匀抽，保证仍然抽得满 k 条。
 */
function weightedPickWithoutReplacement(items, probs, k, rng) {
  const n = items.length;
  const count = Math.max(0, Math.min(Math.round(k), n));
  const remaining = items.map((_, i) => i);
  const weights = probs.slice();
  const picks = [];
  for (let step = 0; step < count; step += 1) {
    let total = 0;
    for (const i of remaining) if (weights[i] > 0) total += weights[i];
    let chosen = -1;
    if (!(total > 0) || !Number.isFinite(total)) {
      const u = drawUnit(rng);
      chosen = remaining[Math.min(remaining.length - 1, Math.floor(u * remaining.length))];
    } else {
      let u = drawUnit(rng) * total;
      for (const i of remaining) {
        const w = weights[i];
        if (!(w > 0)) continue;
        u -= w;
        chosen = i;
        if (u <= 0) break;
      }
      if (chosen < 0) chosen = remaining[remaining.length - 1];
    }
    picks.push(items[chosen]);
    weights[chosen] = 0;
    remaining.splice(remaining.indexOf(chosen), 1);
  }
  return picks;
}

/**
 * 检索抽样的唯一入口（§7.4 + §7.5）。
 *
 * items: [{ id, score, similarity? }]
 * 返回: { picks, probs, familiarity, reason }
 *   picks       —— 抽中的**原条目引用**（不复制，调用方拿到的还是池子里那两个对象）
 *   probs       —— Map(id → 概率)，混合探索噪声后的概率，供审计/调试；id 缺失时键为下标
 *   familiarity —— 本次用的熟悉度
 *   reason      —— 'ok' | 'disabled' | 'empty' | 'unfamiliar'
 *
 * 判定顺序（有讲究）：空池 → 熟悉度不足 → 开关关闭。
 * 熟悉度排在开关前面：§7.5 是「检索层能不能想起来」的总闸，跟「要不要探索」
 * 无关；配置关掉探索时，池子不对上线索仍然应该返回空而不是硬塞 top-K。
 * enabled !== true 时退回确定性 top-K（按 score 降序，同分保持原下标顺序）。
 */
export function sampleRecall(items, { config = {}, rng = Math.random, theta = FAM_THETA, useScore = false } = {}) {
  const arr = Array.isArray(items) ? items : [];
  const cfg = normalizeSamplingConfig(config);
  const familiarity = familiarityOf(arr, { useScore });
  const probs = mixExploration(softmaxProbs(arr.map(scoreOf), { temperature: cfg.temperature }), cfg.epsilon);
  const probMap = new Map();
  arr.forEach((item, i) => {
    probMap.set(probKey(item, i, probMap), probs[i] ?? 0);
  });

  if (arr.length === 0) return { picks: [], probs: probMap, familiarity: 0, reason: 'empty' };
  if (!shouldRecall(familiarity, theta)) {
    return { picks: [], probs: probMap, familiarity, reason: 'unfamiliar' };
  }
  if (cfg.enabled !== true) {
    const order = arr.map((item, i) => ({ item, i, score: scoreOf(item) }));
    order.sort((a, b) => (b.score - a.score) || (a.i - b.i));
    return { picks: order.slice(0, cfg.topK).map((o) => o.item), probs: probMap, familiarity, reason: 'disabled' };
  }
  const picks = weightedPickWithoutReplacement(arr, probs, cfg.topK, rng);
  return { picks, probs: probMap, familiarity, reason: 'ok' };
}

// ---------------------------------------------------------------------------
// [localpatch:v21-rif] 检索诱发遗忘 RIF（v21 设计文稿 §17.3；参照
// emotion_memory_system(2).py:1025-1033 的 rif(picked, pool)）。
// 被想起的记忆会**压制**与它相似但没被想起的记忆：sim ≥ THETA_SIM 的未抽中项，
// 其有效权重乘 (1 − RIF_DECAY·sim)。参数 THETA_SIM=0.5、RIF_DECAY=0.1
// 与 py:480 / py:517 一致；本模块的 associative-network.js 已用同一个 THETA_SIM
// 值做建边门槛（DEFAULT_ASSOC_CONFIG.thetaSim=0.5），两处口径相同。
// ---------------------------------------------------------------------------

/** §17.3 相似度门槛：≥ 它才触发压制（py:480 THETA_SIM）。 */
export const RIF_THETA = 0.5;

/** §17.3 压制强度：sim 时的乘子为 (1 − RIF_DECAY·sim)（py:517 RIF_DECAY）。 */
export const RIF_DECAY = 0.1;

/**
 * RIF「只算不写」：计算检索诱发遗忘后的新权重，**绝不修改传入记录的字段**。
 *
 * 背景：调用方在 memory-card.js 的检索链上，那里不写存储——检索只是读取路径，
 * 任何 W 的变化都必须由调用方显式决定落到哪里（或落不落）。因此本函数不返回
 * 更新后的 items，而是返回一个 Map<record, newWeight>，键是**原记录对象引用**
 * （Map 天然按引用寻址，调用方拿到即可精确对应回池子里的条目）。
 *
 * 语义（逐条对照 py:1025-1033）：
 *   · picked / pool 都是记录数组；pool 里「不在 picked 中」的项才参与压制；
 *   · 对每条这样的项 m，取它与任一 picked 项的**最大**相似度 s
 *     （py 里是顺序遍历、命中即改——但乘 (1−k) 连乘等价于按最大 sim 乘一次，
 *     这里直接取 max，结果一致且不重复惩罚）；
 *   · s ≥ thetaSim 时：newW = max(0, w · (1 − rifDecay·s))，绝不出现负权重；
 *   · s < thetaSim、picked 为空、pool 为空 → 该项不出现在返回 Map 里（权重不动）。
 *
 * 相似度来源：
 *   · similarityOf(a, b)：可选回调（如向量 cosine），返回 [0,1]；命中且为有限数时优先；
 *   · 缺省回退 associative-network.js 的 textSimilarity（字符二字 bigram Dice），
 *     取 max over picked，输入为 `${title} ${text}`（与 linkCandidates 口径一致）；
 *     记录若没有 title/text 字段，相似度为 0，自然不触发。
 *
 * @param {Array} picked 本次被抽中（被想起）的记录
 * @param {Array} pool   完整候选池（含 picked；未抽中的项才可能被压制）
 * @param {{thetaSim?: number, rifDecay?: number, similarityOf?: (a,b)=>number}} [opts]
 *        thetaSim 默认 RIF_THETA=0.5；rifDecay 默认 RIF_DECAY=0.1；
 *        similarityOf 缺省用文本 bigram Dice。
 * @returns {Map<Object, number>} record(原引用) → 压制后的新权重；未被压制的项不在 Map 里。
 */
export function applyRif(picked, pool, { thetaSim = RIF_THETA, rifDecay = RIF_DECAY, similarityOf = null } = {}) {
  const out = new Map();
  const picks = Array.isArray(picked) ? picked : [];
  const pools = Array.isArray(pool) ? pool : [];
  if (picks.length === 0 || pools.length === 0) return out;
  const theta = Number.isFinite(Number(thetaSim)) ? Number(thetaSim) : RIF_THETA;
  const decay = Number.isFinite(Number(rifDecay)) ? Number(rifDecay) : RIF_DECAY;
  const pickedSet = new Set(picks);
  const simOf = typeof similarityOf === 'function' ? similarityOf : null;
  const bodyOf = (r) => `${r?.title ?? ''} ${r?.text ?? ''}`;
  for (const m of pools) {
    if (m == null || typeof m !== 'object' || pickedSet.has(m)) continue;
    let best = 0;
    for (const p of picks) {
      if (p == null || typeof p !== 'object') continue;
      let s;
      if (simOf) {
        const raw = Number(simOf(m, p));
        s = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : textSimilarity(bodyOf(m), bodyOf(p));
      } else {
        s = textSimilarity(bodyOf(m), bodyOf(p));
      }
      if (s > best) best = s;
    }
    if (best >= theta) {
      const w = Math.max(0, Number(m.weight) || 0);
      out.set(m, Math.max(0, w * (1 - decay * best)));
    }
  }
  return out;
}
