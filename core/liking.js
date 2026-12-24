import { currentMemoryRecords } from './correction-state.js?rev=20261224-v51-correction-note-retry';

// [localpatch:liking]
// 好感维度（liking）：面向对象的效价聚合。
// 定位 = predict_affect 的「对象化 + 全量」版本：不是事件的第四维情绪，而是
// 「关于某个对象（target）的全部记忆」按 W×confidence 加权的双效价聚合。
//
// 不变式（与情绪记忆系统一致）：
//   · 进 W 的仍是强度量（I/A/R 非负）；好感是效价聚合，符号只走检索/决策通路，
//     不进 W、不触发遗忘；
//   · 好感完全由记忆派生、可审计——哪条记忆拉高/拉低好感，顺着 target 过滤一查即明；
//   · 数据是引导不是锁：net 只是「倾向」，不钉死她。
//
// 四个免费性质（不需要额外状态）：
//   1. W 已含时间衰减 → 好感随时间降温（忘了就淡了）；
//   2. V 已含 fading affect → 旧伤愈合；
//      [localpatch:liking-time-decay] A21/v19 额外在 net 聚合时给负向项乘 exp(−ageDays/30)：
//      即便存量 V⁻ 未做过 fading，旧怨也会随真实天数衰解（正项不衰减，见 DEFAULT_LIKING_CONFIG）；
//   3. conf 复用置信度 → 转述的坏话不如亲历有分量；
//   4. 双效价 (L⁺, L⁻) 保留 → 又爱又恨不硬压成单数。

export const LIKING_VERSION = 2; // v2：分母防御（minStrength）+ 中性记录不投票，聚合返回多一个 skipped

export const DEFAULT_LIKING_CONFIG = Object.freeze({
  enabled: false,
  negBias: 1.0,   // 负面偏差：≥1 负面更伤好感
  kappaLike: 0.3, // 通路①检索偏置 + 通路②决策偏置的强度
  halo: 0.3,      // 通路③光环/尖角强度
  rLike: 0.3,     // 通路⑤经 R 影响 W 的强度
  gamma: 0.2,     // 通路⑤用的 W0 好感/相关项系数（与 computeWeight0 的 gamma 同源）
  // [localpatch:liking-time-decay] A21/v19 时间衰减：负向效价项带 exp(-ageDays/tauLike)。
  // 设计文稿 §12「V 的 fading affect → 旧伤愈合」+ §16 参数 TAU_LIKE=30.0：负面记忆随时间
  // 和解，正向效价不衰减。记录可用 ageDays 字段（默认 0 → 衰减因子 1 → 旧行为完全不变）。
  tauLike: 30,    // 负向效价衰减时间常数（天），对应 TAU_LIKE
  decayPositive: false, // 实验开关：true 时正向效价 V⁺ 也按同一 tauLike 衰减；v19 默认 false（V⁺ 不衰减）
  // [localpatch:liking-denominator-guard] 分母防御：只聚合「有方向」的记忆。
  // net = (L⁺−negBias·L⁻)/(L⁺+L⁻+ε) 这个归一化在分母很小时会把弱信号放大成极端读数——
  // 真数据上 761 条几乎全是 |效价|≈0.06 的弱信号，分母只有 0.073，于是算出「对主人好感 −0.68」。
  // 只把 max(V⁺,V⁻) ≥ minStrength 的记录算进分母：弱信号不再投票，没方向就是没看法（net=0）。
  minStrength: 0.15,
  // [localpatch:liking-confidence-shrink] 证据量置信收缩：net × n/(n+k)。
  // 起因（2026-12-09 实测 1222 条记录 / 73 个好感对象）：net 是加权平均，
  //   一条 eIntensity=1.0、eValence=∓1 的记忆，均值就直接是 ∓1——一条记忆和三十条记忆权重一样。
  //   实测 48 个对象（66%）只有 1 条记忆，23 个（32%）的 net 钉死在 ±1.000。
  //   于是 retrievalFactor = e^(0.3·net) 让这类对象永久偏 1.35× / 0.74×（±35%）。
  //   「一条证据就该只有一点分量，三十条才该 Solid」——加 count/(count+k) 后：
  //   单条 -1.000 → -0.250（偏置从 ±35% 收到 ±8%），30 条那条 -0.804 → -0.735（几乎不变）。
  // 为什么 k=3：n=1 收缩到 0.25、n=3 到 0.5、n=9 到 0.75——两三句可观察的评价才有半信半疑的分量。
  // 为什么默认开：饱和是 bug 不是偏好；但它确实是行为变更，所以留开关，可随时关回旧口径。
  confidenceShrink: true,
  shrinkK: 3,
});

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clamp01 = (v, fb = 0) => (Number.isFinite(Number(v)) ? clamp(Number(v), 0, 1) : fb);

// [localpatch:valence-consistency] 单条记忆的效价/权重/置信度口径（全仓唯一真相源）。
//   之前 aggregateValence 与 applyLikingFeedback 各写一份（靠注释「改一处两边同步」），
//   recall-purpose / mind-model 又各写一份 clamp——抽成这几个导出函数，全仓只此一处。
//   口径：w = weight（非负）；conf = confidence（缺省/空 → 1）；vp/vn = 双效价（0..1）；c = w·conf。
export function recordValences(rec) {
  const w = Number(rec?.weight) || 0;
  const conf = (rec?.confidence === undefined || rec?.confidence === null || rec?.confidence === '')
    ? 1 : clamp01(Number(rec.confidence));
  const vp = clamp01(Number(rec?.eValencePos ?? rec?.vp) || 0);
  const vn = clamp01(Number(rec?.eValenceNeg ?? rec?.vn) || 0);
  return { w, conf, vp, vn, c: w * conf };
}
export function valencePos(rec) { return recordValences(rec).vp; }
export function valenceNeg(rec) { return recordValences(rec).vn; }
export function valenceNet(rec) { const r = recordValences(rec); return r.vp - r.vn; }
export function confidenceOf(rec) { return recordValences(rec).conf; }
export function weightOf(rec) { return recordValences(rec).w; }

export function normalizeLikingConfig(input) {
  const d = DEFAULT_LIKING_CONFIG;
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const num = (v, fb, lo, hi) => (Number.isFinite(Number(v)) ? clamp(Number(v), lo, hi) : fb);
  return {
    enabled: raw.enabled === true,
    negBias: num(raw.negBias, d.negBias, 0, 5),
    kappaLike: num(raw.kappaLike, d.kappaLike, 0, 1),
    halo: num(raw.halo, d.halo, 0, 1),
    rLike: num(raw.rLike, d.rLike, 0, 1),
    gamma: num(raw.gamma, d.gamma, 0, 1),
    minStrength: num(raw.minStrength, d.minStrength, 0, 1),
    // [localpatch:liking-time-decay] tauLike 钳到正数（要当除数）；decayPositive 只有显式 true 才开。
    tauLike: num(raw.tauLike, d.tauLike, 0.001, 36500),
    decayPositive: raw.decayPositive === true,
    // [localpatch:liking-confidence-shrink] 只有显式 false 才关（默认开），k 钳到正数（要当分母）。
    confidenceShrink: raw.confidenceShrink !== false,
    shrinkK: num(raw.shrinkK, d.shrinkK, 0.001, 100),
  };
}

// target 推导（宁漏勿错，v1 不做 NLP）：
//   · 她自己的话 → 'self'；
//   · 主人的话（tags 含 'owner'）→ 'owner'；
//   · 群友的话（有 senderId）→ 'qq:<QQ号>'；
//   · 其余（B站/无主）→ null，不参与好感聚合。
// 注意：record 没有 isOwner 字段（主人的话只通过 tags 含 'owner' 体现，见 makeRecord），
// 所以这里用 tags 而不是 isOwner。
export function targetOf(record) {
  if (!record) return null;
  if (record.isSelf === true) return 'self';
  const tags = Array.isArray(record.tags) ? record.tags : [];
  if (tags.includes('owner')) return 'owner';
  const sid = String(record.senderId ?? '').trim();
  if (sid) return `qq:${sid}`;
  return null;
}

// 聚合引擎：W×confidence 加权双效价（与 predict_affect 同口径）。
//   L⁺ = Σ W·conf·V⁺ / Σ W·conf，L⁻ = Σ W·conf·V⁻·exp(−ageDays/tauLike) / Σ W·conf；
//   net = (L⁺ − negBias·L⁻) / (L⁺ + L⁻ + ε) ∈ [−1, +1]。
// [localpatch:liking-time-decay] A21/v19：负向项按年龄指数衰减（旧怨和解 / fading affect），
// 正向项不衰减（除非 cfg.decayPositive=true）。ageDays 缺省 0 → exp(0)=1 → 旧公式逐项不变。
// 衰减只进「贡献」(wp/wn)，不进分母 sum：sum 仍是有方向记录的总权重，保证 ageDays=0 与旧行为完全一致。
export function aggregateValence(records, cfg) {
  const negBias = (cfg && Number.isFinite(Number(cfg.negBias)))
    ? Number(cfg.negBias)
    : DEFAULT_LIKING_CONFIG.negBias;
  // [localpatch:liking-denominator-guard] 弱信号不投票：max(V⁺,V⁻) < minStrength 的记录不进分母。
  const minStrength = (cfg && Number.isFinite(Number(cfg.minStrength)))
    ? clamp(Number(cfg.minStrength), 0, 1)
    : DEFAULT_LIKING_CONFIG.minStrength;
  // [localpatch:liking-time-decay] tauLike>0 才做衰减；非法值回落默认 30（对应 TAU_LIKE）。
  const tauLike = (cfg && Number.isFinite(Number(cfg.tauLike)) && Number(cfg.tauLike) > 0)
    ? Number(cfg.tauLike)
    : DEFAULT_LIKING_CONFIG.tauLike;
  const decayPositive = !!(cfg && cfg.decayPositive === true);
  // [localpatch:liking-confidence-shrink] 证据量置信收缩：net × n/(n+k)，n = 参与投票的记录条数。
  // 关掉（confidenceShrink=false）时 k 不生效，net 与旧口径逐位一致。
  const shrinkOn = !(cfg && cfg.confidenceShrink === false);
  const shrinkK = (cfg && Number.isFinite(Number(cfg.shrinkK)) && Number(cfg.shrinkK) > 0)
    ? Number(cfg.shrinkK)
    : DEFAULT_LIKING_CONFIG.shrinkK;
  let wp = 0;
  let wn = 0;
  let sum = 0;
  let skipped = 0;
  const evidence = [];
  const current = currentMemoryRecords(records);
  for (const rec of current) {
    const w = Number(rec.weight) || 0;
    if (w <= 0) continue;
    const conf = (rec.confidence === undefined || rec.confidence === null || rec.confidence === '')
      ? 1
      : clamp(Number(rec.confidence), 0, 1);
    const vp = clamp(Number(rec.eValencePos) || 0, 0, 1);
    const vn = clamp(Number(rec.eValenceNeg) || 0, 0, 1);
    const c = w * conf;
    if (c <= 0) continue;
    // [localpatch:neutral-zero-valence] 「中性 = 没有方向」。写入侧（makeRecord/refine）已经归零，
    // 但存量记录里还有模型当年「label 中性、却带回 ~−0.06 甚至更强负效价」的自相矛盾数据，
    // 它们不会被重新判定（refine 只碰 rule/legacy）。读取时同样按 0 处理：不参与好感投票，
    // 也就不需要为了修一个读数去改写她已经存下来的情绪（见 docs/cases/2026-11-19-core-e2e-test.md）。
    if (String(rec.eLabel ?? '') === '中性') { skipped += 1; continue; }
    if (Math.max(vp, vn) < minStrength) { skipped += 1; continue; }
    // [localpatch:liking-time-decay] ageDays 缺省 0；负数按 0 处理（不放大）。exp(−age/tau) ∈ (0,1]。
    const ageDays = Number.isFinite(Number(rec.ageDays)) ? Math.max(0, Number(rec.ageDays)) : 0;
    const decay = Math.exp(-ageDays / tauLike);
    wp += c * vp * (decayPositive ? decay : 1);
    wn += c * vn * decay;
    sum += c;
    evidence.push({
      id: rec.id,
      text: rec.text,
      weight: w,
      confidence: conf,
      vp,
      vn,
    });
  }
  if (sum <= 0) return { Lp: 0, Ln: 0, net: 0, count: 0, skipped, evidence: [], wp: 0, wn: 0, sum: 0 };
  const Lp = wp / sum;
  const Ln = wn / sum;
  const rawNet = clamp((Lp - negBias * Ln) / (Lp + Ln + 1e-6), -1, 1);
  // [localpatch:liking-confidence-shrink] 一条证据只能有一点分量：n=1 → ×0.25，n=3 → ×0.5，n→∞ → ×1。
  const n = evidence.length || 0;
  const shrink = shrinkOn && n > 0 ? n / (n + shrinkK) : 1;
  const net = clamp(rawNet * shrink, -1, 1);
  // [localpatch:liking-feedback-trace] 累计量随结果返回：供 applyLikingFeedback 做增量记账。
  // netRaw / shrink 一并带出：调参的人要看得出「是他真的这么想，还是证据太少被收着了」。
  return { Lp, Ln, net, netRaw: rawNet, shrink, count: evidence.length, skipped, evidence, wp, wn, sum };
}

/**
 * [localpatch:liking-feedback-trace] 反馈 → 好感 delta 记账：算「这次反馈」对「这个 target 的好感」
 * 造成的增量，让「她为什么从喜欢变成讨厌」可审计。
 *
 *   · before  = 一次 aggregateValence 的返回值（含 wp/wn/sum 累计量；没传就当 0）；
 *   · feedback = 新入库的一条记忆（带 eValencePos/eValenceNeg/weight/confidence/eLabel/ageDays）；
 *   · 口径与 aggregateValence 完全一致（negBias / minStrength / 中性跳过 / 时间衰减）——改一处两边同步。
 *   · 返回 { before, after, delta, contribution }：delta = after − before（好感净变化），
 *     contribution = 这条反馈投进去的累计量（wp/wn/c + 是否投票 + 跳过原因）。
 */
export function applyLikingFeedback(before, feedback, cfg) {
  const negBias = (cfg && Number.isFinite(Number(cfg.negBias)))
    ? Number(cfg.negBias)
    : DEFAULT_LIKING_CONFIG.negBias;
  const minStrength = (cfg && Number.isFinite(Number(cfg.minStrength)))
    ? clamp(Number(cfg.minStrength), 0, 1)
    : DEFAULT_LIKING_CONFIG.minStrength;
  const tauLike = (cfg && Number.isFinite(Number(cfg.tauLike)) && Number(cfg.tauLike) > 0)
    ? Number(cfg.tauLike)
    : DEFAULT_LIKING_CONFIG.tauLike;
  const decayPositive = !!(cfg && cfg.decayPositive === true);
  // [localpatch:liking-confidence-shrink] 与 aggregateValence 同一口径。
  // 增量记账（不重扫全表）要收缩「n 条投票」，而 n 在 before 里是累计的——
  // 谁手里有完整记录就用 before.count 传进来；没有就只按「这次新增的那条」估，
  // 结果是保守的（收缩得更狠），delta 仍是同号、不会把好人记成坏人。
  const shrinkOn = !(cfg && cfg.confidenceShrink === false);
  const shrinkK = (cfg && Number.isFinite(Number(cfg.shrinkK)) && Number(cfg.shrinkK) > 0)
    ? Number(cfg.shrinkK)
    : DEFAULT_LIKING_CONFIG.shrinkK;

  const w = Number(feedback?.weight) || 0;
  const conf = (feedback?.confidence === undefined || feedback?.confidence === null || feedback?.confidence === '')
    ? 1 : clamp(Number(feedback.confidence), 0, 1);
  const vp = clamp(Number(feedback?.eValencePos) || 0, 0, 1);
  const vn = clamp(Number(feedback?.eValenceNeg) || 0, 0, 1);
  const c = w * conf;
  const ageDays = Number.isFinite(Number(feedback?.ageDays)) ? Math.max(0, Number(feedback.ageDays)) : 0;
  const decay = Math.exp(-ageDays / tauLike);

  let contribution;
  if (c <= 0) {
    contribution = { c: 0, wp: 0, wn: 0, voted: false, skipped: 'weight' };
  } else if (String(feedback?.eLabel ?? '') === '中性') {
    contribution = { c: 0, wp: 0, wn: 0, voted: false, skipped: 'neutral' };
  } else if (Math.max(vp, vn) < minStrength) {
    contribution = { c: 0, wp: 0, wn: 0, voted: false, skipped: 'weak' };
  } else {
    contribution = {
      c,
      wp: c * vp * (decayPositive ? decay : 1),
      wn: c * vn * decay,
      voted: true,
      skipped: '',
    };
  }

  const wp = (Number(before?.wp) || 0) + contribution.wp;
  const wn = (Number(before?.wn) || 0) + contribution.wn;
  const sum = (Number(before?.sum) || 0) + contribution.c;
  const beforeNet = clamp(Number(before?.net) || 0, -1, 1);
  // [localpatch:liking-confidence-shrink] 证据条数：before.count 优先（完整记录），
  // 否则按「历史里这条反馈之外还有没有投票」估 1：b.sum > 0 说明 before 里至少有一条投过票。
  const beforeCount = Number.isFinite(Number(before?.count))
    ? Math.max(0, Number(before.count))
    : ((Number(before?.sum) || 0) > 0 ? 1 : 0);
  const nAfter = beforeCount + (contribution.voted ? 1 : 0);
  const shrinkAfter = shrinkOn && nAfter > 0 ? nAfter / (nAfter + shrinkK) : 1;
  let after = { Lp: 0, Ln: 0, net: 0, netRaw: 0 };
  if (sum > 0) {
    const Lp = wp / sum;
    const Ln = wn / sum;
    const rawNet = clamp((Lp - negBias * Ln) / (Lp + Ln + 1e-6), -1, 1);
    after = { Lp, Ln, net: clamp(rawNet * shrinkAfter, -1, 1), netRaw: rawNet };
  }
  // [localpatch:liking-feedback-trace] before 这一侧也要按**同一个 shrinkAfter** 重算，
  // 否则 delta 会混进「整表收缩基线漂移」这一项，读数会骗人。
  //
  // 实测反例（k=3 收缩上线后 test-outreach-cognition 红的根因）：
  //   before 只有 1 条正证据 → net = 1.000 × 0.25 = 0.250；
  //   投进一条负反馈后证据变 2 条 → 系数涨到 0.40，即使分母里多了负的，
  //   after = 0.346 > before = 0.250 → delta 显示 +0.096（"被晾之后反而更亲了"）。
  //   真实情况是：这条负反馈确实在往下拉，只是同时缩系数放宽把整表往上抬了一截。
  // 所以这里算两个数：
  //   · delta          = after − beforeBaseline（同 shrinkAfter 口径）→「这条反馈自己的净影响」
  //   · baselineShift  = beforeBaseline − beforeNet            →「条数变化带动的整表漂移」
  //   两者相加才等于「观测到的好感变化」，日志想看哪个都有。
  let beforeSameBasis = beforeNet;
  {
    const bwp = Number(before?.wp) || 0;
    const bwn = Number(before?.wn) || 0;
    const bsum = Number(before?.sum) || 0;
    if (bsum > 0) {
      const bLp = bwp / bsum;
      const bLn = bwn / bsum;
      const bRaw = clamp((bLp - negBias * bLn) / (bLp + bLn + 1e-6), -1, 1);
      beforeSameBasis = clamp(bRaw * shrinkAfter, -1, 1);
    }
  }
  const delta = Math.round((after.net - beforeSameBasis) * 1000) / 1000;
  const baselineShift = Math.round((beforeSameBasis - beforeNet) * 1000) / 1000;
  return {
    before: beforeNet,
    after: after.net,
    delta,
    baselineShift,
    beforeSameBasis,
    contribution,
    shrink: shrinkAfter,
    count: nAfter,
  };
}

// 对单个 target 的好感。
export function liking(target, records, cfg) {
  const current = currentMemoryRecords(records);
  const rel = current.filter((r) => targetOf(r) === target);
  const agg = aggregateValence(rel, cfg);
  return { target, ...agg };
}

/**
 * [localpatch:liking-by-label] 对象情绪的「多情绪并存」视图：按 label 聚合强度。
 * 与 aggregateValence（L⁺/L⁻ 双效价）互补——双效价回答「喜欢还是讨厌」，这里回答
 * 「对她现在是什么情绪组合」（joy + fear 可以并存）。同样由记忆派生、可审计，
 * 不另起状态（消掉 mind-model 里独立的 EmotionState/objectMood）。
 *
 * 口径：dim[label] = Σ W·conf·eIntensity[该 label] / Σ W·conf[该 label] ∈ [0,1]；
 * dominant 取强度最大的 label。中性/空 label 不投票（同 aggregateValence）。
 */
export function likingByLabel(target, records, cfg) {
  const current = currentMemoryRecords(records);
  const rel = current.filter((r) => targetOf(r) === target);
  const weighted = new Map();
  const sum = new Map();
  for (const rec of rel) {
    const w = Number(rec.weight) || 0;
    if (w <= 0) continue;
    const conf = (rec.confidence === undefined || rec.confidence === null || rec.confidence === '')
      ? 1 : clamp(Number(rec.confidence), 0, 1);
    const c = w * conf;
    if (c <= 0) continue;
    const label = String(rec.eLabel ?? '').trim();
    if (!label || label === '中性') continue;
    const I = clamp(Number(rec.eIntensity) || 0, 0, 1);
    weighted.set(label, (weighted.get(label) || 0) + c * I);
    sum.set(label, (sum.get(label) || 0) + c);
  }
  const dims = {};
  let dominant = null;
  let dominantI = 0;
  for (const [label, s] of sum) {
    const intensity = s > 0 ? clamp((weighted.get(label) || 0) / s, 0, 1) : 0;
    dims[label] = intensity;
    if (intensity > dominantI) { dominant = label; dominantI = intensity; }
  }
  return { target, dims, dominant, count: rel.length };
}

// 全量：按 target 分组聚合，按 |net| 降序（情绪最浓的排最前）。
export function likingAll(records, cfg) {
  const byTarget = new Map();
  for (const rec of currentMemoryRecords(records)) {
    const t = targetOf(rec);
    if (!t) continue;
    if (!byTarget.has(t)) byTarget.set(t, []);
    byTarget.get(t).push(rec);
  }
  const out = [];
  for (const [t, rel] of byTarget) out.push(liking(t, rel, cfg));
  out.sort((a, b) => (Math.abs(b.net) - Math.abs(a.net)) || (b.count - a.count));
  return out;
}

// ══════════════════════════════════════════════════════════════════════════
// 反哺（大纲 §16 v6）：好感回到系统的五条通路
//
// ① 检索偏置    logit += kappaLike·net        → 检索分数 ×e^(kappaLike·net)
// ② 输出决策    decide 附加 liking            → approach' = approach + kappaLike·net
// ③ 光环/尖角   Vp'=Vp·(1+H·net)，Vn'=Vn·(1−H·net)
// ④ 抑制调节    抑制项 ×(1−max(0,net))        → 对喜欢的人，负面记忆没那么难想起
// ⑤ 经 R 影响 W R'=R+rLike·max(0,net)         → ΔW = gamma·rLike·max(0,net)（W0 对 R 加性）
//
// ★ 与大纲 v6 的**唯一有意偏离**：五条通路全部走「读取期偏置」，不改存储。
//   大纲把 ③⑤ 放在 appraise（编码期）——新事件入库时用已有记忆的好感改写它自己的
//   V/R，再据此算 W。CoreEcho 不这么做，理由三条：
//     1.「核心是亲历情绪」：编码期改写会把「她当时真实感到的 V」覆盖成被好感解释过的
//        版本，原始感受就找不回来了；读取期偏置下 V 永远是原值，偏置只在读的瞬间施加。
//     2. 可回退：开关关掉，一切复原（与本项目「默认关 + 可见行为变化交给配置」一致）；
//        编码期改写一旦落盘，关开关也回不去。
//     3. 无顺序依赖：编码期偏置下「谁先入库」会决定后来者的情绪，同一批记忆不同入库
//        顺序得到不同结果；读取期偏置对同一份数据永远同解。
//   代价：观感上等价、数值上不等价（不写回 W/V）。收益（可回退 + 可审计 + 无顺序依赖）
//   大于代价，且更贴合「数据是引导不是锁」。
// ══════════════════════════════════════════════════════════════════════════

/** 一次性算出「每个对象的好感 net」，供检索/聚合批量查（O(n)）。 */
export function likingIndex(records, cfg) {
  const index = new Map();
  for (const r of likingAll(records, cfg)) index.set(r.target, r.net);
  return index;
}

/** 查一条记录所属对象的好感；无 target 或不在索引里 → 0（不偏置）。
 *  [localpatch:liking-time-decay] 时间衰减已在 aggregateValence（经 likingIndex）算进 net，
 *  这里只做查表 + 钳制，不再二次衰减（否则会把 ageDays 衰减叠加两遍）。 */
export function netOf(index, record) {
  if (!index) return 0;
  const t = targetOf(record);
  if (!t) return 0;
  return clamp(Number(index.get(t)) || 0, -1, 1);
}

/** 通路①：logit += kappaLike·net ⟺ 分数 ×e^(kappaLike·net)。 */
export function retrievalFactor(net, kappaLike = DEFAULT_LIKING_CONFIG.kappaLike) {
  const n = clamp(Number(net) || 0, -1, 1);
  const k = clamp(Number(kappaLike) || 0, 0, 1);
  return Math.exp(k * n);
}

/** 通路③：光环/尖角——喜欢的人的坏事记轻、讨厌的人的好事记轻。 */
export function haloAdjust(vp, vn, net, halo = DEFAULT_LIKING_CONFIG.halo) {
  const n = clamp(Number(net) || 0, -1, 1);
  const h = clamp(Number(halo) || 0, 0, 1);
  return {
    vp: clamp(clamp(Number(vp) || 0, 0, 1) * (1 + h * n), 0, 1),
    vn: clamp(clamp(Number(vn) || 0, 0, 1) * (1 - h * n), 0, 1),
  };
}

/** [localpatch:v21-alignment] §30 回溯性再评价（recalled_valence，py:798-803）：
 *  检索时用「当前对该记忆对象的净好感」重新染色旧记忆的效价——不改存储，
 *  只在读取期给这条记忆一个新的 (vp′, vn′) 读数：
 *    L = 当前好感（likeIndex 查表）；vp′ = clamp(V⁺·(1+RETRO·L))；vn′ = clamp(V⁻·(1−RETRO·L))。
 *  现在的我喜欢谁，谁的旧事就都显得暖一点；现在讨厌谁，旧好也被压低。
 *  无 target / 不在索引里 / likeIndex 为空 → 原样返回（retro 不生效）。
 *  与通路③ haloAdjust 的区别：halo 在「编码时」解读新事件，recalledValence 在「检索时」重染旧记忆。 */
export const RETRO = 0.3; // §30 回溯强度，对应 py RETRO=0.3

export function recalledValence(record, likeIndex, { retro = RETRO } = {}) {
  const vp = clamp(Number(record?.eValencePos) || 0, 0, 1);
  const vn = clamp(Number(record?.eValenceNeg) || 0, 0, 1);
  const r = clamp(Number(retro) || 0, 0, 1);
  if (!likeIndex || !record) return { vp, vn, changed: false };
  const t = targetOf(record);
  if (!t || !likeIndex.has(t)) return { vp, vn, changed: false };
  const L = clamp(Number(likeIndex.get(t)) || 0, -1, 1);
  return {
    vp: clamp(vp * (1 + r * L), 0, 1),
    vn: clamp(vn * (1 - r * L), 0, 1),
    changed: true,
  };
}

/** 通路④：抑制缩放——喜欢的人(net>0)的负面记忆没那么难想起；net≤0 不放大抑制。 */
export function suppressionScale(net) {
  return 1 - Math.max(0, clamp(Number(net) || 0, -1, 1));
}

/** 通路⑤：R'=R+rLike·max(0,net)，W0 对 R 是加性的 → ΔW = gamma·rLike·max(0,net)。 */
export function weightDelta(net, cfg) {
  const rLike = Number.isFinite(Number(cfg?.rLike)) ? clamp(Number(cfg.rLike), 0, 1) : DEFAULT_LIKING_CONFIG.rLike;
  const gamma = Number.isFinite(Number(cfg?.gamma)) ? clamp(Number(cfg.gamma), 0, 1) : DEFAULT_LIKING_CONFIG.gamma;
  return gamma * rLike * Math.max(0, clamp(Number(net) || 0, -1, 1));
}

/** 通路②：决策偏置——approach' = clamp01(approach + kappaLike·net)。 */
export function approachWithLiking(approach, net, kappaLike = DEFAULT_LIKING_CONFIG.kappaLike) {
  const a = clamp(Number(approach) || 0, 0, 1);
  const n = clamp(Number(net) || 0, -1, 1);
  const k = clamp(Number(kappaLike) || 0, 0, 1);
  return clamp(a + k * n, 0, 1);
}
