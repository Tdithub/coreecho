// [localpatch:spontaneity] 灵性（spontaneity）：联想跳跃 + 决策冲动（设计文稿 §22）。
//
// 为什么要有它：现在的检索永远走高分的路（top-N 就是答案），行动永远选最高分——
// 结果是「太正确、太可预测」。设计文稿 §22 要求两个「不完美」的机制来模拟灵光一现：
//   ① 联想跳跃 LEAP_PROB=0.15：检索时以 15% 概率不按最高分走，跳到一条**语义距离较远**
//      但通过联想/情绪线索弱相关的记忆上；
//   ② 决策冲动 IMPULSE_PROB=0.2：在「该不该做某个动作」的决策点上以 20% 概率打破常规打分，
//      选一个**非最优但可接受**的选项。
// 两者都属于「偏离理性」的行为，所以设计文稿刚性要求**均进审计日志**——这里不写日志字符串，
// 只产出结构化审计对象（{ kind, fired, prob, reason, pickedId, alternatives, ... }），
// 由调用方（bridge / memory-card）决定写哪条 jsonl、怎么统计。
//
// 三条纪律（和记忆系统其余模块一致）：
//   · 纯函数、零 IO、不看全局状态；rng 可注入 → 单测能钉住「触发/不触发」两侧；
//   · 默认 enabled:false（CoreEcho 惯例：新机制默认关 + shadow），关掉时一律不改变行为，
//     但仍然返回一条 reason='disabled' 的审计记录，方便 shadow 期统计「本来会跳几次」；
//   · 失败一律降级为「不跳/不冲动」（返回 picked:null），绝不抛错、绝不返回半个结果。
//
// 一次调用最多抽两次随机数：第 1 次决定「这次要不要灵性一下」（roll），第 2 次决定
// 「灵性到哪个候选」（pick）。抽数顺序固定 → 注入同一个 rng 序列即可完全复现。

export const SPONTANEITY_VERSION = 1;

/** 联想跳跃概率（设计文稿 §22 参数表 LEAP_PROB）。 */
export const LEAP_PROB = 0.15;

/** 决策冲动概率（设计文稿 §22 参数表 IMPULSE_PROB）。 */
export const IMPULSE_PROB = 0.2;

// [localpatch:v22-alignment] §32 自发回想（v22）：无线索时记忆自己冒出来的三个参数。
/** 基线触发概率（参数表 SPONT_PROB）；实际概率 = SPONT_PROB·(1+心境强度)。 */
export const SPONT_PROB = 0.2;
/** 心境对分布的加成（SPONT_MOOD_GAIN）：开心时好事先冒，低落时负面闯入。 */
export const SPONT_MOOD_GAIN = 2.0;
/** 语境对分布的加成（SPONT_CTX_GAIN）：越贴当前语境越容易被想起。 */
export const SPONT_CTX_GAIN = 1.0;
/**
 * 闪光灯记忆的闯入加成（py:456 的 (1+FLASH_BOOST)，FLASH_BOOST=1.5）。
 * 文稿 §32 正文漏写了这一项，但 py 定稿的无线索分布里带着它——
 * 语义上很合理：闪光灯记忆本来就是「甩不掉」的那类。以 py 为准。
 */
export const SPONT_FLASH_BOOST = 1.5;

/**
 * 默认配置。全冻结，避免上层共享对象被就地改坏。
 *   enabled         总开关，默认关（新机制默认关 + shadow 的惯例）
 *   leapProb        联想跳跃概率，夹 [0,1]
 *   impulseProb     决策冲动概率，夹 [0,1]
 *   leapMinRank     跳过前 N 名才算「跳」（N>=1；默认 3 = 前三名不算跳）
 *   leapMinDistance 至少离最高分多远才算「跳」（夹 [0,1]；默认 0.3）
 */
export const DEFAULT_SPONTANEITY = Object.freeze({
  enabled: false,
  leapProb: LEAP_PROB,
  impulseProb: IMPULSE_PROB,
  leapMinRank: 3,
  leapMinDistance: 0.3,
  // [localpatch:v22-alignment] §32 自发回想：与 leap/impulse 共用 enabled 总开关，
  //   三个概率/增益各自可调；默认值取设计文稿 §17 参数表。
  spontProb: SPONT_PROB,
  spontMoodGain: SPONT_MOOD_GAIN,
  spontCtxGain: SPONT_CTX_GAIN,
});

/** 「数值化」：只认有限数字或非空数字串；其它（null/''/布尔/对象/NaN）一律 null。 */
function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 概率夹到 [0,1]；坏值回默认。 */
function probOf(v, fallback) {
  const n = toNum(v);
  return n === null ? fallback : clamp(n, 0, 1);
}

/**
 * 配置收口：坏值回默认，概率夹 [0,1]，leapMinRank 必须是 >=1 的整数，
 * leapMinDistance 夹 [0,1]。返回值是新对象，不改入参。
 */
export function normalizeSpontaneityConfig(input = {}) {
  const d = DEFAULT_SPONTANEITY;
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};

  // leapMinRank：先取整再校验；0/负数/非数字都属于「坏值」，回默认 3 而不是硬夹成 1
  // （夹成 1 会让「跳过前 0 名」这种坏配置悄悄生效，等于把最高分候选也当成了跳跃目标）。
  const rankRaw = toNum(src.leapMinRank);
  const rank = rankRaw === null ? d.leapMinRank : Math.round(rankRaw);
  const leapMinRank = rank >= 1 ? rank : d.leapMinRank;

  const distRaw = toNum(src.leapMinDistance);

  // [localpatch:v22-alignment] §32 自发回想三参数收口：概率夹 [0,1]，增益拒负（非负进权重，
  //   不变式②）——坏值一律回默认，与其它字段同一套纪律。
  const moodGainRaw = toNum(src.spontMoodGain);
  const ctxGainRaw = toNum(src.spontCtxGain);

  return {
    enabled: src.enabled === true,
    leapProb: probOf(src.leapProb, d.leapProb),
    impulseProb: probOf(src.impulseProb, d.impulseProb),
    leapMinRank,
    leapMinDistance: distRaw === null ? d.leapMinDistance : clamp(distRaw, 0, 1),
    spontProb: probOf(src.spontProb, d.spontProb),
    spontMoodGain: moodGainRaw === null ? d.spontMoodGain : Math.max(0, moodGainRaw),
    spontCtxGain: ctxGainRaw === null ? d.spontCtxGain : Math.max(0, ctxGainRaw),
  };
}

/** 抽一次随机数，夹到 [0,1)。rng 不是函数 / 抛错 / 返回 NaN 都当「不灵性」(1)。 */
function draw(rng) {
  if (typeof rng !== 'function') return 1;
  let v;
  try {
    v = Number(rng());
  } catch {
    return 1;
  }
  if (!Number.isFinite(v)) return 1;
  const c = clamp(v, 0, 1);
  // 抽到正好 1 时压到 1−ε，免得 floor(1*len) 越界；1 本身也必然不触发概率判断。
  return c >= 1 ? 1 - Number.EPSILON : c;
}

/** 干净的候选数组：丢掉非对象项，保留原顺序（调用方保证已按 score 降序）。 */
function listOf(items) {
  return Array.isArray(items) ? items.filter((x) => x && typeof x === 'object') : [];
}

const idsOf = (list) => list.map((x) => (x.id === undefined ? null : x.id));

/**
 * 距离参照系：整列都有 similarity 就用 similarity，否则退回 score。
 * 不混用两套刻度（相似度 0..1 vs 分数 0..10），否则 leapMinDistance 的含义会漂。
 */
function distanceOf(list) {
  const useSimilarity = list.length > 0 && list.every((x) => Number.isFinite(Number(x.similarity)));
  return (entry) => {
    const n = Number(useSimilarity ? entry?.similarity : entry?.score);
    return Number.isFinite(n) ? n : 0;
  };
}

/**
 * 机制一：联想跳跃。候选已按 score 降序（下标 0 就是「常规会选的那条」）。
 *
 * 判定顺序：开没开 → 有没有候选 → 掷骰子（roll < leapProb 才跳）→ 找目标（排除 top-N、
 * 且距离最高分 >= leapMinDistance）→ 从目标池里随机挑一条。任一步不成立就 picked:null。
 *
 * @param {Array<{id: any, score: number, similarity?: number}>} candidates
 * @param {{config?: object, rng?: () => number}} [opts]
 * @returns {{picked: object|null, audit: object}}
 */
export function maybeLeap(candidates, { config = {}, rng = Math.random } = {}) {
  const cfg = normalizeSpontaneityConfig(config);
  const list = listOf(candidates);

  const audit = {
    kind: 'leap',
    fired: false,
    prob: cfg.leapProb,
    reason: '',
    pickedId: null,
    /** 候选 id 列表（这次拿到的全部候选，按原顺序）。 */
    alternatives: idsOf(list),
    /** 常规会选的那条（最高分）；跳跃就是在越它。 */
    baselineId: list.length ? (list[0].id ?? null) : null,
    /** 实际参与「跳到哪」抽签的子集 id（排除 top-N 与太近的）。 */
    poolIds: [],
    roll: null,
    pickRoll: null,
    rank: null,
    distance: null,
  };

  if (!cfg.enabled) {
    return { picked: null, audit: { ...audit, reason: 'disabled' } };
  }
  if (list.length === 0) {
    return { picked: null, audit: { ...audit, reason: 'no-candidates' } };
  }

  const roll = draw(rng);
  audit.roll = roll;
  if (!(roll < cfg.leapProb)) {
    // 严格小于：roll 正好等于 prob 时不触发（边界落在「不跳」侧，和概率语义一致）。
    return { picked: null, audit: { ...audit, reason: 'prob-miss' } };
  }

  const distance = distanceOf(list);
  const ref = distance(list[0]);
  const pool = [];
  for (let i = cfg.leapMinRank; i < list.length; i += 1) {
    const d = ref - distance(list[i]);
    // 距离必须为正且够远：太近的不是「跳」，是「顺手拿第二名」。
    if (d > 0 && d >= cfg.leapMinDistance) pool.push({ entry: list[i], index: i, distance: d });
  }
  audit.poolIds = idsOf(pool.map((p) => p.entry));

  if (pool.length === 0) {
    // 没有合适目标（候选太少 / 除 top-N 外都贴得太近）→ 放弃跳跃。
    return { picked: null, audit: { ...audit, reason: 'no-target' } };
  }

  const pickRoll = draw(rng);
  const idx = Math.min(pool.length - 1, Math.floor(pickRoll * pool.length));
  const chosen = pool[idx];

  return {
    picked: chosen.entry,
    audit: {
      ...audit,
      fired: true,
      reason: 'leaped',
      pickedId: chosen.entry.id ?? null,
      pickRoll,
      rank: chosen.index,
      distance: Math.round(chosen.distance * 1000) / 1000,
    },
  };
}

/**
 * 机制二：决策冲动。动作已按 score 降序。
 *
 * 「常规选择」= 第一个可接受的动作（acceptable !== false；省略视为可接受）。
 * 「冲动的选项池」= 除了常规选择之外、其余 acceptable 的动作——只有池子非空时才可能冲动，
 * 否则返回 null（没有次优可选项时，冲动没有意义，不能拿不可接受的选项去冒险）。
 *
 * @param {Array<{id: any, score: number, acceptable?: boolean}>} actions
 * @param {{config?: object, rng?: () => number}} [opts]
 * @returns {{picked: object|null, audit: object}}
 */
export function maybeImpulse(actions, { config = {}, rng = Math.random } = {}) {
  const cfg = normalizeSpontaneityConfig(config);
  const list = listOf(actions);
  const acceptableOf = (a) => a.acceptable !== false;

  const baselineIndex = list.findIndex(acceptableOf);
  const baseline = baselineIndex >= 0 ? list[baselineIndex] : null;
  const pool = list.filter((a, i) => i !== baselineIndex && acceptableOf(a));

  const audit = {
    kind: 'impulse',
    fired: false,
    prob: cfg.impulseProb,
    reason: '',
    pickedId: null,
    /** 动作 id 列表（这次拿到的全部动作，按原顺序）。 */
    alternatives: idsOf(list),
    /** 常规会选的那条（第一个可接受的）；冲动就是在越它。 */
    baselineId: baseline ? (baseline.id ?? null) : null,
    /** 可冲动到的子集 id（可接受且不是常规选择）。 */
    poolIds: idsOf(pool),
    roll: null,
    pickRoll: null,
    rank: null,
  };

  if (!cfg.enabled) {
    return { picked: null, audit: { ...audit, reason: 'disabled' } };
  }
  if (list.length === 0) {
    return { picked: null, audit: { ...audit, reason: 'no-candidates' } };
  }

  const roll = draw(rng);
  audit.roll = roll;
  if (!(roll < cfg.impulseProb)) {
    return { picked: null, audit: { ...audit, reason: 'prob-miss' } };
  }
  if (pool.length === 0) {
    // 没有「可接受的非最优项」→ 不冲动（宁可返回 null，也不选不可接受的选项）。
    return { picked: null, audit: { ...audit, reason: 'no-target' } };
  }

  const pickRoll = draw(rng);
  const idx = Math.min(pool.length - 1, Math.floor(pickRoll * pool.length));
  const chosen = pool[idx];

  return {
    picked: chosen,
    audit: {
      ...audit,
      fired: true,
      reason: 'impulse',
      pickedId: chosen.id ?? null,
      pickRoll,
      rank: list.indexOf(chosen),
    },
  };
}

/**
 * 机制三：自发回想（v22 §32）。没有外部线索时，让记忆自己冒出来。
 *
 * 设计文稿 v22 §22：
 *   触发概率 ∝ (1 + 心境强度)；分布 = W·(1 + SPONT_MOOD_GAIN·mood·cong)·(1 + SPONT_CTX_GAIN·cos(vec,ctx))
 * 对应 py `spontaneous_recall(memories, V_cur, ctx=None)`（emotion_memory_system(3).py:1266-1291）。
 *
 * 与 py 的两处**有意偏离**（都会写进 docs/cases）：
 *   1. py 在 `mood·cong` 为强负时会让单条权重变成负数（1 + 2·1·(−1) = −1），
 *      轮盘总和可能 ≤0，最后靠 `return pool[-1]` 兜底——这违反不变式②「进权重的量非负」，
 *      且让"最后一名"莫名其妙成为默认答案。这里把每条权重夹到 ≥0，总和为 0 时返回 null。
 *   2. py 直接从全局 `random` 与 `recalled_valence` 取数；这里 rng 可注入、效价可由调用方
 *      预先重染（传 `vp/vn` 即可，§30 的 recalledValence 结果直接喂进来），保持纯函数。
 *
 * @param {Array<{id: any, weight: number, vp?: number, vn?: number, state?: string,
 *                ctxSim?: number}>} memories
 *        候选记忆。`vp`/`vn` 是**读取期**效价（已按 §30 重染过的），缺省 0。
 * @param {{mood?: {Vcp?: number, Vcn?: number, V?: number}, config?: object,
 *          rng?: () => number, ctxSimOf?: (m: any) => number}} [opts]
 * @returns {{picked: object|null, audit: object}}
 */
export function spontaneousRecall(memories, { mood = null, config = {}, rng = Math.random, ctxSimOf = null } = {}) {
  const cfg = normalizeSpontaneityConfig(config);
  // 只从「还在池子里」的记忆里冒（py: state in (active, fade)）；没给 state 视为在池内。
  const list = listOf(memories).filter((m) => {
    const st = m.state ?? m.clarity;
    return st === undefined || st === null || st === 'active' || st === 'fade';
  });

  const vcp = clamp(Number(mood?.Vcp ?? Math.max(0, Number(mood?.V) || 0)) || 0, 0, 1);
  const vcn = clamp(Number(mood?.Vcn ?? Math.max(0, -(Number(mood?.V) || 0))) || 0, 0, 1);
  const moodStrength = vcp + vcn;

  const audit = {
    kind: 'spontaneous',
    fired: false,
    prob: cfg.spontProb,
    reason: '',
    pickedId: null,
    moodStrength: Math.round(moodStrength * 1000) / 1000,
    /** 这次参与轮盘的全部候选 id（按原顺序）。 */
    alternatives: idsOf(list),
    roll: null,
    pickRoll: null,
    /** 每条候选的最终权重（审计用，方便复现「为什么是它」）。 */
    weights: [],
  };

  if (!cfg.enabled) {
    return { picked: null, audit: { ...audit, reason: 'disabled' } };
  }
  if (list.length === 0) {
    return { picked: null, audit: { ...audit, reason: 'no-candidates' } };
  }

  // 触发概率 ∝ (1 + 心境强度)：越激动越容易走神想起什么。夹到 [0,1]。
  const prob = clamp(cfg.spontProb * (1 + moodStrength), 0, 1);
  audit.prob = Math.round(prob * 1000) / 1000;

  const roll = draw(rng);
  audit.roll = roll;
  if (!(roll < prob)) {
    return { picked: null, audit: { ...audit, reason: 'prob-miss' } };
  }

  const weights = [];
  const nums = [];
  for (const m of list) {
    const w0 = Math.max(0, Number(m.weight) || 0);
    const vp = clamp(Number(m.vp) || 0, 0, 1);
    const vn = clamp(Number(m.vn) || 0, 0, 1);
    const cong = vp * vcp + vn * vcn;
    // 心境滤镜：与检索层同构（同号放大、异号压低），但不允许压到负数。
    let w = w0 * Math.max(0, 1 + cfg.spontMoodGain * moodStrength * cong);
    const ctxSim = ctxSimOf ? Number(ctxSimOf(m)) : Number(m.ctxSim);
    if (Number.isFinite(ctxSim)) {
      w *= Math.max(0, 1 + cfg.spontCtxGain * clamp(ctxSim, -1, 1));
    }
    // py:456 的分布还带一个 (1+FLASH_BOOST)：闪光灯记忆闯入性更强
    // （「低落时负面/闪光灯闯入」）。coreecho 侧 flashbulb 标记在 record.flashbulb。
    if (m.flashbulb === true) {
      w *= 1 + SPONT_FLASH_BOOST;
    }
    const safe = Math.max(0, w);
    weights.push(safe);
    nums.push(Math.round(safe * 1000) / 1000);
  }
  audit.weights = nums;

  const total = weights.reduce((a, b) => a + b, 0);
  if (!(total > 0)) {
    // 全是 0 权重（比如一轮全被异号心境压平）→ 这次没有念头浮上来，而不是硬塞最后一条。
    return { picked: null, audit: { ...audit, reason: 'zero-weight' } };
  }

  const pickRoll = draw(rng);
  audit.pickRoll = pickRoll;
  // 轮盘赌：pickRoll ∈ [0,1) 乘总和落到某条上。
  const target = pickRoll * total;
  let acc = 0;
  for (let i = 0; i < list.length; i += 1) {
    acc += weights[i];
    if (target < acc) {
      return {
        picked: list[i],
        audit: { ...audit, fired: true, reason: 'recalled', pickedId: list[i].id ?? null, rank: i },
      };
    }
  }
  // 浮点误差兜底：落到最后一条非零权重的候选上。
  const last = weights.reduce((keep, w, i) => (w > 0 ? i : keep), -1);
  const chosen = last >= 0 ? list[last] : null;
  return {
    picked: chosen,
    audit: { ...audit, fired: Boolean(chosen), reason: chosen ? 'recalled' : 'zero-weight',
      pickedId: chosen?.id ?? null, rank: last },
  };
}
