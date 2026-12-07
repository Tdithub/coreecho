/**
 * [localpatch:weight-effects] 存储权重三效应（大纲 §4.1 情绪饱和 / §4.2 峰终 / §4.4 间隔）。
 *
 * 设计原则（用户 m00756）：数据是引导不是锁。这三个效应都只是「在 W0 之上小幅修正」，
 * 让该浮上来的记忆稍微多浮一点，绝不该把某条记忆钉死或彻底抹掉 —— 所以：
 *  · 全部默认关（只有 config 显式 true 才开）；
 *  · 系数都很小（η=0.5 / δ=0.3,ε=0.2 / r_f=0.05）；
 *  · 都是纯函数、零 IO，可离线单测。
 *
 * 三条与设计文档的映射（如实说明）：
 *  · 情绪饱和 e^(−η·n_same)：直接照搬，n_same = 近期（sameWindowH 内）同 label 记录数。
 *  · 间隔效应 r_f·(1−W/W_MAX)·(1−e^(−Δt/τ))：照搬，Δt = 距上次被检索的天数。
 *  · 峰终 δ·I_peak + ε·I_end：设计文档里是「事件分段」的产物（一个情节多事件取峰/尾）。
 *    CoreEcho 是「一条消息 = 一条记忆」，没有情节聚合；最接近的「一串情绪采样」就是
 *    emotionHistory（每次重判推一版）。所以这里用 emotionHistory 的峰值 + 最近值，
 *    语义从「情节的峰/尾」平移成「这条记忆被反复重新体会的峰/尾」。
 */

export const WEIGHT_EFFECTS_VERSION = 1;

/**
 * 首因效应（v21 设计文稿 py:694-695，encode 侧）：`if 0 < born <= PRIMACY_K: W0 += PRIMACY_BONUS`。
 * 最早入库的前 K 条记忆（bornIndex 从 1 计数）在编码时小幅抬 W0 —— 「最初的记忆」天然更重。
 */
export const PRIMACY_K = 3;
export const PRIMACY_BONUS = 0.3;

/** 编码特异性 KAPPA_CTX（v21 参数表 :513 附近）：检索时 cue 与编码时上下文一致则加分的系数。 */
export const KAPPA_CTX = 0.3; // coreecho 检索链无独立 ctx 通道，此常量预留，等 cue-ctx 相似度通路接上再用

/** 存储权重上界（大纲 §10 W_MAX）。CoreEcho 的 W0 实际在 [0, ~2.2] 区间，*/
export const W_MAX = 10.0;

/** 情绪饱和：近期同 label 越多，新来的同类情绪越「见怪不怪」→ 乘 e^(−η·n)。 */
export const DEFAULT_SATIATION = Object.freeze({
  enabled: false,
  /** 饱和系数：n 每 +1，权重乘 e^(−η)。η 越大压得越狠。
   *  mode='days' 时 n = 窗口内「同标签出现过的天数」，η 才用得上正常量级（0.1 左右）。 */
  eta: 0.5,
  /** 「近期」窗口（小时）。只有窗口内、同 label 的记录才计入 n_same。 */
  sameWindowH: 24,
  /** [localpatch:novelty-days] 计数口径：'count' = 窗口内同标签条数（旧口径，粗标签一灌就到底）；
   *  'days' = 窗口内同标签出现过的「天数」（一天来 50 条也只算 1）。默认保持旧口径，显式配置才切。 */
  mode: 'count',
  /** mode='days' 时的「近期」窗口（天）。24h 下按天计数最多只有 1 天，会退化成二值，所以要拉长。 */
  sameWindowDays: 14,
});

/** 峰终：反复重历一条记忆时，峰值强度 + 最近强度 小幅抬权重（§4.2）。 */
export const DEFAULT_PEAK_END = Object.freeze({
  enabled: false,
  /** 峰值系数。 */
  deltaPeak: 0.3,
  /** 结尾系数。 */
  epsEnd: 0.2,
});

/** 间隔重复：隔得越久再被想起，回冲越大（§4.4，带饱和项 1−W/W_MAX）。 */
export const DEFAULT_SPACING = Object.freeze({
  enabled: false,
  /** 回冲系数。 */
  rF: 0.05,
  /** 时间常数（天）。Δt/τ 越大，gain 越接近 1。 */
  tauSp: 3.0,
});

const clamp01 = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
};
const num = (v, fb, lo, hi) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};
const asObj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

export function normalizeSatiation(input = {}) {
  const d = DEFAULT_SATIATION;
  const raw = asObj(input);
  return {
    enabled: raw.enabled === true,
    eta: num(raw.eta, d.eta, 0, 3),
    sameWindowH: num(raw.sameWindowH, d.sameWindowH, 1, 24 * 30),
    mode: String(raw.mode ?? '').trim() === 'days' ? 'days' : 'count',
    sameWindowDays: num(raw.sameWindowDays, d.sameWindowDays, 1, 90),
  };
}

export function normalizePeakEnd(input = {}) {
  const d = DEFAULT_PEAK_END;
  const raw = asObj(input);
  return {
    enabled: raw.enabled === true,
    deltaPeak: num(raw.deltaPeak, d.deltaPeak, 0, 2),
    epsEnd: num(raw.epsEnd, d.epsEnd, 0, 2),
  };
}

export function normalizeSpacing(input = {}) {
  const d = DEFAULT_SPACING;
  const raw = asObj(input);
  return {
    enabled: raw.enabled === true,
    rF: num(raw.rF, d.rF, 0, 1),
    tauSp: num(raw.tauSp, d.tauSp, 0.1, 100),
  };
}

/** 饱和地板：最多压 60%（0.4）。同类情绪再多，也不能把一条记忆彻底归零（设计原意「见怪不怪」，
 *  不是「抹掉」）。 */
export const SATIATION_FLOOR = 0.4;

/** 情绪饱和因子：max(floor, e^(−η·n))。n 越大越接近地板（同类情绪见怪不怪，但不归零）。 */
export function satiationFactor(nSame, eta, floor = SATIATION_FLOOR) {
  const n = Math.max(0, Math.round(Number(nSame) || 0));
  const e = Number.isFinite(Number(eta)) && Number(eta) >= 0 ? Number(eta) : 0.5;
  const f = Number.isFinite(Number(floor)) && Number(floor) >= 0 ? Number(floor) : SATIATION_FLOOR;
  return Math.max(f, Math.exp(-e * n));
}

/** [localpatch:novelty-days] 「窗口内同标签出现过几天」——按**天**去重计数，不是按条数。
 *  动机：eLabel 只有 6 类、中性占 79%，按条数算 n_same 中位数 97 → satiation 永远落 0.4 地板，
 *  新颖度这一维没有区分度（2026-12-07 实测 98.1% 在地板）。按天计数至少能区分
 *  「天天都是中性」和「偶尔一次负面」。
 *
 *  @param {Array} records 记忆记录（可含自己，用 excludeId 排掉）
 *  @param {{label?: string, at?: number|string, windowDays?: number, excludeId?: string}} opt
 *  @returns {number} 去重后的天数（本地时区自然日）
 */
export function distinctLabelDays(records, { label = '', at = Date.now(), windowDays = 14, excludeId = '' } = {}) {
  const want = String(label ?? '').trim();
  if (!want) return 0;
  const nowMs = Number.isFinite(Number(at)) ? Number(at) : Date.parse(at);
  if (!Number.isFinite(nowMs)) return 0;
  const span = Math.max(1, Number(windowDays) || 14) * 24 * 3600 * 1000;
  const days = new Set();
  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec || (excludeId && rec.id === excludeId)) continue;
    if (String(rec.eLabel ?? '').trim() !== want) continue;
    const t = Date.parse(rec.createdAt);
    if (!Number.isFinite(t)) continue;
    const age = nowMs - t;
    if (age < 0 || age > span) continue;
    const d = new Date(t);
    days.add(`${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`);
  }
  return days.size;
}

/** 新颖度折扣本身（不含 weight）：无字段的老记录按 1。**唯一实现**，别处不要手写。 */
export function satiationShareOf(record) {
  const s = Number(record?.satiationScale);
  // 坏值 / 缺省 / ≤0 一律按「不打折」：0 若当打折用，会让这条记忆在排序里永远出不来。
  if (!Number.isFinite(s) || s <= 0) return 1;
  return Math.min(1, s);
}

/** [localpatch:novelty-split] 新颖度打折：weight × satiationScale。无 satiationScale → 原样（老记录）。
 *  只给「检索排序」用（retrievalScore）；不乘进存储的 weight（重要度）——否则 tier/遗忘被新颖度拖垮。 */
export function applySatiationScale(weight, record) {
  const w = Math.min(W_MAX, Math.max(0, Number(weight) || 0) * satiationShareOf(record));
  return Math.round(w * 1000) / 1000;
}

/** [localpatch:novelty-split] 检索排序分 = 重要度(weight) × 新颖度(satiationScale)。
 *  tier / 遗忘 / 注入继续看 weight；只有「取哪些、排第几」用这个分。
 *  2026-12-07 起这里也是**唯一实现**：predictAffect 的候选排序改调它，不再手写乘法。 */
export function retrievalScore(record) {
  return applySatiationScale(Number(record?.weight) || 0, record);
}

/**
 * 峰终加成：δ·I_peak + ε·I_end。
 * history = emotionHistory 数组，每条含 I（强度 0~1）。少于 2 版无「峰/尾」可言，返回 0。
 */
export function peakEndBoost(history, cfg = {}) {
  const c = { ...DEFAULT_PEAK_END, ...asObj(cfg) };
  const hist = Array.isArray(history) ? history : [];
  if (hist.length < 2) return 0;
  const Is = hist.map((h) => clamp01(h && h.I));
  const peak = Math.max(...Is);
  const end = Is[Is.length - 1];
  return c.deltaPeak * peak + c.epsEnd * end;
}

/**
 * 间隔重复加成：rF·(1−W/W_MAX)·(1−e^(−Δt/τ))。Δt 单位「天」。
 */
export function spacingBoost(dtDays, weight, cfg = {}) {
  const c = { ...DEFAULT_SPACING, ...asObj(cfg) };
  const dt = Math.max(0, Number(dtDays) || 0);
  const w = Math.max(0, Number(weight) || 0);
  const gain = 1 - Math.exp(-dt / c.tauSp);
  return c.rF * gain * (1 - w / W_MAX);
}

/**
 * 首因效应（py:694-695，encode 侧）：bornIndex 从 1 计数，1..K 返回 PRIMACY_BONUS，否则 0。
 * bornIndex 非法（≤0 / 非有限）不算首因 —— 与 python 里 `0 < born` 的守卫一致。
 * 纯函数。K/bonus 可通过 opts 覆盖（默认 PRIMACY_K=3 / PRIMACY_BONUS=0.3）。
 */
export function primacyBoost(bornIndex, { primacyK = PRIMACY_K, primacyBonus = PRIMACY_BONUS } = {}) {
  const k = Number.isFinite(Number(primacyK)) ? Math.max(0, Number(primacyK)) : PRIMACY_K;
  const bonus = Number.isFinite(Number(primacyBonus)) ? Number(primacyBonus) : PRIMACY_BONUS;
  const born = Number(bornIndex);
  if (!Number.isFinite(born) || born <= 0 || !Number.isInteger(born)) return 0;
  return born <= k ? bonus : 0;
}

/**
 * 近因效应（py:790，检索 logit 侧）：`rec = KAPPA_REC·e^(−ageDays / TAU_REC)`。
 * 刚发生的记忆 logit 加分最大（KAPPA_REC=0.3），随时间指数衰减，时间常数 TAU_REC=5 天。
 * ageDays 非法（NaN/负数）一律按 0 处理（clamp 到 ≥0，与 python 的 age=max(0,…) 口径一致）。
 * 纯函数。
 */
export function recencyBoost(ageDays, { kappaRec = 0.3, tauRec = 5.0 } = {}) {
  const kappa = Number.isFinite(Number(kappaRec)) ? Number(kappaRec) : 0.3;
  const tau = Number.isFinite(Number(tauRec)) && Number(tauRec) > 0 ? Number(tauRec) : 5.0;
  const age = Math.max(0, Number(ageDays) || 0);
  return kappa * Math.exp(-age / tau);
}

/**
 * 检索多样性罚项（py:788，logit 减项）：`rp = DIV / (1 + max(0, daysSince))`。
 * 刚被检索过（days≈0）罚最重（DIV=0.3），隔得越久罚越趋近 0 —— 抑制「同一条记忆连着刷屏」。
 * daysSince 非法/负数按 0 处理。纯函数。
 */
export function diversityPenalty(daysSinceLastRetrieval, { div = 0.3 } = {}) {
  const d = Number.isFinite(Number(div)) ? Number(div) : 0.3;
  const days = Math.max(0, Number(daysSinceLastRetrieval) || 0);
  return d / (1 + days);
}
