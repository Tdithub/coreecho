// [localpatch:review-anchor] 会话整理 + 锚点（2026-12-09 用户设计）。
//
// 用户原话：
//   「给睡前一个功能，让她睡前可以给自己整理记忆，记忆不再是零碎的，而是她自己
//    主观的想法、是整齐的（类似一段段上下文）。但这可能会很长、很快挤满记忆卡，
//    所以这段记忆以锚点出现在记忆系统里，只有一个标题，类似超链接，打开才能看到上下文。」
//
// 设计结论（本文档与代码一致）：
//   原文层（机器）  不动——W/分层/衰减需要细粒度，且它是校验底稿
//   整理层（她的）  她每晚把零碎记忆重写成一段段叙事，可反复改写（那是她的主观）
//   锚点层          整理稿在注入里只留「一行标题」，正文按需展开（memory-find 的用法）
//
// 为什么不能覆盖原文：一条折叠成叙事，衰减与召回就失去依据；整理可能记错或美化，
// 原文是唯一能回溯的东西。所以两层并存，锚点连接。
//
// 纯函数零 IO：整理稿正文存在哪（jsonl / md / sqlite）由宿主决定，这里只给结构与判据。

import { stageOf } from './memory-stage.js?rev=20261224-v51-correction-note-retry';
import { currentMemoryRecords } from './correction-state.js?rev=20261224-v51-correction-note-retry';

export const REVIEW_ANCHOR_VERSION = 1;

export const DEFAULT_REVIEW_CONFIG = Object.freeze({
  enabled: false,          // 灰度纪律：默认关，开了才注入锚点
  titleMaxChars: 24,       // 锚点标题上限（一行装得下）
  maxInjected: 12,         // 一次最多给几个锚点（再多就成噪声）
  budgetBlock: 'review',   // 归 prompt-budget 的哪个块（独立一档，不跟 misc 抢）
  expandLimit: 4000,       // 「打开」一次最多返回多少字
  expandHardLimit: 16000,  // 硬上限（防一次倒出整本）
  maxPages: null,          // 整理稿条数上限（null = 不限，靠合并策略控制）
  // [localpatch:anchor-affect] 锚点带「冷/暖 + 酸甜苦辣」：让标题一行就知道这块记忆是什么滋味。
  showAffect: true,        // 关掉就只给纯标题
  // [localpatch:anchor-meta] 是否在锚点行显示她写的场景/人物/关系。
  // 默认 false = 保持朦胧（记忆的真实质感：先模糊印象，再展开）；
  // 打开才显示，且只显示**她自己写的**字段——系统不推断、不补全。
  showMeta: false,
  affectDecayDays: 45,     // 温度随时间变冷的时间常数（天）：久远的事自然凉下来
  // [localpatch:cognition-inertia] 认知惯性：整理稿只**推动**认知，不翻盘。
  //   原则（用户 2026-12-09 提醒）：认知模型本来就不完全受新记忆影响，情绪也另有倾向。
  //   落地口径与 PC 端 liking 的「证据量置信收缩 net×n/(n+k)」同一条纪律：
  //   一次整理＝一条证据，即使它概括了十条记忆，也只按宗数算、不按条数算。
  reviewSchemaBase: 1.0,   // 单篇整理的基础权重（机器图式常到 4~10，它永远不压过）
  reviewSchemaStep: 0.25,  // 每多概括一条记忆，权重 +0.25（对数，越加越钝）
  reviewSchemaMax: 2.5,    // 封顶：再多的整理也压不过机器图式
  // [localpatch:anchor-lifecycle] 锚点的冷热与退后（2026-12-09 用户拍板补这一环）：
  //   她有「去看才会出现原文」的路径，但系统原来不知道她看没看——
  //   分不清「天天打开」和「写完没人看」，也就没法让旧叙事退后。
  //   这里只降不删：退后 = 不进常驻注入，检索仍可达；打开一次就复活。
  openBoostStep: 0.5,      // 每打开一次的权重加成（对数）
  openBoostMax: 2.5,       // 加成上限（打开再多也翻不了天）
  openDecayDays: 60,       // 多久没打开，冷热减半（时间常数）
  activeMin: 0.6,          // 冷热低于此值 → 退后（archived）
  // [localpatch:review-pick] 睡前候选清单（2026-12-10 接线）：
  //   她把「今天还能留什么」当成选择题来做，系统只负责摆 3~5 条，挑不挑由她。
  candidateMaxItems: 5,    // 一次最多摆几条（3~5 是「能一眼扫完」的量）
  candidateGistChars: 28,  // 每条的长度上限（她只认一句话的钩子，细节 review_open 再看）
  candidateMinChars: 6,    // 太短的碎句不是「一件事」：真档案里「好」「晚安」「明天」全挤在候选里
  // [localpatch:pre-sleep-moment] 2026-12-10 用户纠正：「睡前」是**每次休眠**（这一轮要收尾/潜水），
  //   不是某个固定时段。所以这里不再按钟点摆，由宿主把「此刻是不是要睡」这个事实传进来。
  candidateOnPreSleep: true, // false = 关掉这个门槛（手动常驻，排查用）
});

const clampInt = (v, fb, lo, hi) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};

export function normalizeReviewConfig(input) {
  const d = DEFAULT_REVIEW_CONFIG;
  const raw = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  return {
    enabled: raw.enabled === true,
    titleMaxChars: clampInt(raw.titleMaxChars, d.titleMaxChars, 6, 60),
    maxInjected: clampInt(raw.maxInjected, d.maxInjected, 1, 100),
    budgetBlock: typeof raw.budgetBlock === 'string' ? raw.budgetBlock.slice(0, 24) : d.budgetBlock,
    expandLimit: clampInt(raw.expandLimit, d.expandLimit, 200, 60000),
    expandHardLimit: clampInt(raw.expandHardLimit, d.expandHardLimit, 200, 60000),
    maxPages: raw.maxPages === null || raw.maxPages === undefined
      ? null : clampInt(raw.maxPages, 200, 1, 100000),
    showAffect: raw.showAffect !== false,
    showMeta: raw.showMeta === true,
    affectDecayDays: clampInt(raw.affectDecayDays, d.affectDecayDays, 1, 3650),
    reviewSchemaBase: Number.isFinite(Number(raw.reviewSchemaBase)) ? Number(raw.reviewSchemaBase) : d.reviewSchemaBase,
    reviewSchemaStep: Number.isFinite(Number(raw.reviewSchemaStep)) ? Number(raw.reviewSchemaStep) : d.reviewSchemaStep,
    reviewSchemaMax: Number.isFinite(Number(raw.reviewSchemaMax)) ? Number(raw.reviewSchemaMax) : d.reviewSchemaMax,
    openBoostStep: Number.isFinite(Number(raw.openBoostStep)) ? Number(raw.openBoostStep) : d.openBoostStep,
    openBoostMax: Number.isFinite(Number(raw.openBoostMax)) ? Number(raw.openBoostMax) : d.openBoostMax,
    openDecayDays: Math.max(1, Number(raw.openDecayDays) || d.openDecayDays),
    activeMin: Number.isFinite(Number(raw.activeMin)) ? Number(raw.activeMin) : d.activeMin,
    candidateMaxItems: clampInt(raw.candidateMaxItems, d.candidateMaxItems, 1, 12),
    candidateGistChars: clampInt(raw.candidateGistChars, d.candidateGistChars, 8, 120),
    candidateMinChars: clampInt(raw.candidateMinChars, d.candidateMinChars, 0, 60),
    // [localpatch:pre-sleep-moment] 旧键 candidateFromHour / candidateToHour 已废弃（不读、也告警不了）：
    // 睡前是「每次休眠那一刻」，时钟不是判据。留着旧键不报错，只是为了不让旧 config.json 炸。
    candidateOnPreSleep: raw.candidateOnPreSleep !== false,
  };
}

// ══════════════════════════════════════════════════════════════════════════
// [localpatch:anchor-affect] 锚点的「冷/暖 + 酸甜苦辣」（2026-12-09 用户提）
// 她说：「锚点可以加上之前的数据，这样就知道这块记忆到底是冷的还是暖的（类似酸甜苦辣）」
// 没有情感的锚点只是目录；带上滋味，一行标题就能认出「这是甜的」「这是苦的」。
//   warmth = 加权净效价（正=暖，负=冷），再乘时间衰减（久远的事自然凉下来）
//   flavor = 甜/苦/辣/酸/平 —— 由效价正负 × 唤醒度决定（辣=负面高唤醒，苦=负面低唤醒）
// ══════════════════════════════════════════════════════════════════════════

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);
const clamp11 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(-1, Number(v))) : 0);

/**
 * 从成员记录汇总出这块记忆的滋味。
 * @param {object} page 整理稿（用 memberIds 关联原文）
 * @param {Array} records 原文记录（宿主传进来；可为空）
 * @param {object} [opts] { now, config }
 * @returns {{ warmth:number, flavor:string, label:string, count:number } | null}
 *   null = 没有成员数据（不编造滋味）
 */
export function summarizeReviewAffect(page, records = [], { now = Date.now(), config = {} } = {}) {
  const cfg = normalizeReviewConfig(config);
  const ids = new Set((Array.isArray(page?.memberIds) ? page.memberIds : []).map(String));
  // [localpatch:anchor-affect-snapshot] 没写 memberIds 就**不算**：以前「没指定成员 = 取全部」，
  //   那会让一篇没挂成员的整理稿拿到别人记忆的味道——宁可没有滋味，不发错的味道。
  if (!ids.size) return null;
  const list = (Array.isArray(records) ? records : []).filter((r) => r && ids.has(String(r.id ?? '')));
  if (!list.length) return null;

  let wSum = 0;
  let vSum = 0;
  let aSum = 0;
  for (const rec of list) {
    const w = Math.max(0, Number(rec.weight) || 0);
    const conf = rec.confidence === undefined || rec.confidence === null || rec.confidence === ''
      ? 1 : clamp01(rec.confidence);
    const c = w * conf;
    if (c <= 0) continue;
    const vp = clamp01(rec.eValencePos ?? rec.vp);
    const vn = clamp01(rec.eValenceNeg ?? rec.vn);
    const intensity = clamp01(rec.eIntensity ?? rec.intensity ?? 0.5);
    wSum += c;
    vSum += c * (vp - vn) * intensity;
    aSum += c * clamp01(rec.eArousal ?? rec.arousal ?? intensity);
  }
  if (wSum <= 0) return null;

  const rawWarmth = clamp11(vSum / wSum);
  // 时间衰减：用最近一条的时间（越久越凉），45 天半程
  const times = list.map((r) => Number(r.at) || Date.parse(r.createdAt ?? '') || 0).filter((t) => t > 0);
  const latest = times.length ? Math.max(...times) : 0;
  const decay = latest > 0
    ? Math.pow(0.5, Math.max(0, now - latest) / 86_400_000 / cfg.affectDecayDays)
    : 1;
  const warmth = Math.round(clamp11(rawWarmth * decay) * 100) / 100;
  const arousal = clamp01(aSum / wSum);
  const flavor = flavorOf(rawWarmth, arousal);
  const temp = warmth > 0.15 ? '暖' : warmth < -0.15 ? '冷' : '温';
  return { warmth, flavor, label: `${temp}·${flavor}`, count: list.length };
}

/** 酸甜苦辣（+平）的判定：效价方向 × 唤醒度。 */
export function flavorOf(valence, arousal = 0.5) {
  const v = clamp11(valence);
  const a = clamp01(arousal);
  if (Math.abs(v) < 0.15) return '平';
  if (v > 0) return '甜';                    // 正面：甜（不管强度）
  return a >= 0.55 ? '辣' : '苦';            // 负面高唤醒=辣（气/急），低唤醒=苦（难过/遗憾）
}

/** 滋味快照清洗：只留 warmth/flavor/label/count，数值越界丢弃。 */
function sanitizeAffectSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const warmth = Number(raw.warmth);
  const count = Math.floor(Number(raw.count));
  const flavor = String(raw.flavor ?? '').trim();
  const label = String(raw.label ?? '').trim();
  if (!Number.isFinite(warmth) || warmth < -1 || warmth > 1) return null;
  if (!flavor && !label) return null;
  return {
    warmth: Math.round(warmth * 100) / 100,
    flavor: flavor.slice(0, 8),
    label: label.slice(0, 16),
    count: Number.isFinite(count) && count > 0 ? count : 0,
    at: Number(raw.at) > 0 ? Number(raw.at) : 0,
  };
}

/**
 * 规整一篇整理稿。
 * @param {object} page { id, title, period?, at?, body, memberIds?, tags? }
 * @returns {{ ok, page, reason }} page 含 chars/title 截断
 */
export function normalizeReviewPage(page, config = {}) {
  const cfg = normalizeReviewConfig(config);
  const src = page && typeof page === 'object' ? page : {};
  const id = String(src.id ?? '').trim().slice(0, 64);
  if (!id) return { ok: false, page: null, reason: 'missing-id' };
  const body = String(src.body ?? src.text ?? '').trim();
  if (!body) return { ok: false, page: null, reason: 'empty-body' };
  // [localpatch:review-source] 原文参考：写记忆锚点时这段对话的原文，附在印象下面供日后回看。
  // 原文不参与印象的注入/权重，只在 review_open 展开时跟在正文后面；只留文字，不塞图片/转发大字段。
  const sourceText = String(src.sourceText ?? '').trim().slice(0, 200000);
  let title = String(src.title ?? '').replace(/\s+/g, ' ').trim();
  if (!title) return { ok: false, page: null, reason: 'missing-title' };
  const truncatedTitle = title.length > cfg.titleMaxChars;
  if (truncatedTitle) title = title.slice(0, cfg.titleMaxChars - 1) + '…';
  const at = Number(src.at) > 0 ? Number(src.at) : 0;
  return {
    ok: true,
    reason: '',
    page: {
      id,
      title,
      period: String(src.period ?? '').slice(0, 24), // 如 '2026-12-08' 或 '12-08~12-09'
      at,
      chars: body.length,
      body,
      sourceText,
      memberIds: (Array.isArray(src.memberIds) ? src.memberIds : []).map(String).filter(Boolean).slice(0, 200),
      tags: (Array.isArray(src.tags) ? src.tags : []).map(String).filter(Boolean).slice(0, 8),
      // [localpatch:anchor-meta] 可选索引字段：她写才有，系统不推断（推断错了没处说理）。
      // 只进检索与 showMeta 显示，**不进默认注入**——注入保持朦胧。
      scene: String(src.scene ?? '').trim().slice(0, 16),
      persons: (Array.isArray(src.persons) ? src.persons : [])
        .map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 8),
      relation: String(src.relation ?? '').trim().slice(0, 16),
      // [localpatch:anchor-lifecycle] 打开记录：她真的看过几次、最后一次什么时候。
      openCount: Math.max(0, Math.floor(Number(src.openCount) || 0)),
      lastOpenedAt: Number(src.lastOpenedAt) > 0 ? Number(src.lastOpenedAt) : 0,
      // [localpatch:anchor-affect-snapshot] 滋味快照：写入那一刻这块记忆是什么味道。
      //   为什么存下来：滋味本该是「当时」的，不该随她哪天打开而变；
      //   也让注入不必每轮去翻 records（PC 端 anchors({records:[]}) 曾因此永远算不出滋味）。
      //   只认四个字段、数值钳制；坏快照当没有，回落到现算。
      affect: sanitizeAffectSnapshot(src.affect),
    },
  };
}

// ══════════════════════════════════════════════════════════════════════════
// [localpatch:anchor-lifecycle] 锚点的冷热、退后与复活（2026-12-09 用户拍板）
//   她的整理稿现在只有「注入一行标题 → 打开才见正文」这条路径，
//   但系统不知道她看没看——分不清「天天打开」和「写完没人看」。
//   补上之后：打开 → 变热 → 排前；久不打开 → 变冷 → 退后（不删，检索可达）；
//   再打开一次 → 复活。和记忆的「降层还能浮起」同构，也和「放手不是删除」同一条纪律。
// ══════════════════════════════════════════════════════════════════════════

/**
 * 冷热度：基础分 × 打开加成 × 时间衰减。
 * @returns {number} 0.1 ~ 6 左右（与机器图式不同量纲，只用于锚点内部排序）
 */
export function reviewAnchorScore(page, { now = Date.now(), config = {} } = {}) {
  const cfg = normalizeReviewConfig(config);
  const memberCount = Array.isArray(page?.memberIds) ? page.memberIds.length : 0;
  const base = cfg.reviewSchemaBase + Math.log2(1 + memberCount) * cfg.reviewSchemaStep;
  const opens = Math.max(0, Number(page?.openCount) || 0);
  const openBoost = Math.min(cfg.openBoostMax, 1 + cfg.openBoostStep * Math.log2(1 + opens));
  // 计时钟：最近一次打开优先，没打开过就用整理时间
  const clock = Number(page?.lastOpenedAt) || Number(page?.at) || 0;
  const days = clock > 0 ? Math.max(0, (now - clock) / 86_400_000) : 0;
  const decay = Math.pow(0.5, days / cfg.openDecayDays);
  return Math.round(base * openBoost * decay * 1000) / 1000;
}

/**
 * 生命周期判定：active（常驻注入）/ archived（退后，只在检索里可达）。
 * 退后之后**不删**——她随时能搜到、能打开，打开即复活。
 * @returns {{ stage:'active'|'archived', score:number, reason:string }}
 */
export function resolveReviewStage(page, { now = Date.now(), config = {} } = {}) {
  const cfg = normalizeReviewConfig(config);
  const score = reviewAnchorScore(page, { now, config: cfg });
  if (score < cfg.activeMin) {
    const opens = Math.max(0, Number(page?.openCount) || 0);
    return { stage: 'archived', score, reason: opens > 0 ? 'cold-after-opens' : 'never-opened-cold' };
  }
  return { stage: 'active', score, reason: 'hot' };
}

/**
 * [localpatch:anchor-retire] 2026-12-11 主人：「掉层提示，无论是现在零散的记忆还是锚点。」
 *
 * 整理稿也会退后：`archived` 不进常驻注入，只在检索里可达（不删、打开即复活）。
 * 但以前这件事是**静默**发生的——零散记忆有「在变模糊」的提示，整理稿没有。
 * 这里把两类都摆出来，交给她的提示词：
 *   · soon     ：还 active，但冷热已经压到门槛附近（`activeMin * forecastRatio` 以下），按半衰期算还有几天；
 *   · retired  ：刚退后不久（`justRetiredDays` 之内），告诉她「这篇已经不进常驻注入了，要就打开一次」。
 *
 * @returns {{items: Array, soon: number, retired: number, total: number}}
 */
export const ANCHOR_RETIRE_DEFAULTS = Object.freeze({
  forecastRatio: 1.4,   // 冷热在门槛 1.4 倍以内 → 当「快退后了」提示
  justRetiredDays: 3,   // 退后 3 天内还提一次（超过就不吵了）
  maxItems: 5,
});

export function pendingAnchorRetirements(pages = [], { now = Date.now(), config = {}, maxItems, forecastRatio, justRetiredDays } = {}) {
  const cfg = normalizeReviewConfig(config);
  const d = ANCHOR_RETIRE_DEFAULTS;
  const ratio = Number(forecastRatio) > 1 ? Number(forecastRatio) : d.forecastRatio;
  const retiredDays = Number(justRetiredDays) >= 0 ? Number(justRetiredDays) : d.justRetiredDays;
  const cap = Number(maxItems) >= 1 ? Math.floor(Number(maxItems)) : d.maxItems;
  const floor = Number(cfg.activeMin) || 0.6;
  const halfLife = Number(cfg.openDecayDays) || 60;
  const items = [];
  for (const page of Array.isArray(pages) ? pages : []) {
    if (!page || typeof page !== 'object' || !page.id) continue;
    const { stage, score } = resolveReviewStage(page, { now, config: cfg });
    // 半衰期口径：score(t) = score · 0.5^(t / openDecayDays) → 掉到门槛要多少天
    const daysLeft = score > 0 ? Math.max(0, halfLife * Math.log2(score / floor)) : 0;
    // 「刚退后」的判据不能只看「最近打开过」：退后发生在计时钟走满 T 天的那一刻，
    // 所以 retired 的定义是 age ∈ (T, T + justRetiredDays]——T 按这篇自己的基础权重算。
    const memberCount = Array.isArray(page?.memberIds) ? page.memberIds.length : 0;
    const base = (Number(cfg.reviewSchemaBase) || 1) + Math.log2(1 + memberCount) * (Number(cfg.reviewSchemaStep) || 0);
    const opens = Math.max(0, Number(page?.openCount) || 0);
    const boost = Math.min(Number(cfg.openBoostMax) || 2.5, 1 + (Number(cfg.openBoostStep) || 0.5) * Math.log2(1 + opens));
    const retireDays = base * boost > floor ? halfLife * Math.log2((base * boost) / floor) : 0;
    const clock = Number(page.lastOpenedAt) || Number(page.at) || 0;
    const ageDays = clock > 0 ? Math.max(0, (now - clock) / 86_400_000) : 0;
    const baseRow = {
      id: String(page.id),
      kind: 'anchor',
      title: String(page.title || page.period || '').trim().slice(0, 24) || '（没标题）',
      period: String(page.period || '').slice(0, 12),
      score: Math.round(score * 1000) / 1000,
      openCount: opens,
    };
    if (stage === 'active' && score < floor * ratio) {
      items.push({ ...baseRow, stage: 'soon', daysLeft: Math.round(daysLeft * 10) / 10 });
    } else if (stage === 'archived' && ageDays <= retireDays + retiredDays) {
      // 刚跨过门槛不久（retiredDays 之内），还值得提一次；再往后的就不吵了。
      items.push({ ...baseRow, stage: 'retired', daysLeft: 0, ageDays: Math.max(0, ageDays - retireDays) });
    }
  }
  // 先「快退后的」（越快越前），再「刚退后的」（越新越前）
  items.sort((a, b) => {
    if (a.stage !== b.stage) return a.stage === 'soon' ? -1 : 1;
    return a.stage === 'soon' ? a.daysLeft - b.daysLeft : a.ageDays - b.ageDays;
  });
  const picked = items.slice(0, cap);
  return {
    items: picked,
    soon: items.filter((i) => i.stage === 'soon').length,
    retired: items.filter((i) => i.stage === 'retired').length,
    total: items.length,
  };
}

/**
 * 记一次打开（纯函数，返回新 page；调用方负责落盘）。
 * 打开即复活：archived 的页只要被打开过，冷热立刻回升（因为计时钟刷新到 now）。
 * @returns {{ page: object, revived: boolean }}
 */export function recordReviewOpen(page, { now = Date.now() } = {}) {
  const src = page && typeof page === 'object' ? { ...page } : {};
  const before = resolveReviewStage(src, { now });
  src.openCount = Math.max(0, Math.floor(Number(src.openCount) || 0)) + 1;
  src.lastOpenedAt = now;
  const after = resolveReviewStage(src, { now });
  return { page: src, revived: before.stage === 'archived' && after.stage === 'active' };
}

/**
 * 选本轮注入哪些锚点（只给标题，不给正文）。
 * 排序：有 at 的按时间倒序（近的在前）；无 at 的按标题稳定排序垫后。
 * @returns {{ lines: string[], used: Array, omitted: Array, chars: number, block: string }}
 */
export function selectReviewAnchors({ pages = [], records = [], config = {}, now = Date.now() } = {}) {
  records = currentMemoryRecords(records);
  const cfg = normalizeReviewConfig(config);
  if (!cfg.enabled) return { lines: [], used: [], omitted: [], chars: 0, block: cfg.budgetBlock };
  const list = (Array.isArray(pages) ? pages : [])
    .map((p) => normalizeReviewPage(p, cfg))
    .filter((r) => r.ok)
    .map((r) => r.page);
  // [localpatch:anchor-lifecycle] 排序改按**冷热**，不再纯按时间：
  //   天天打开的旧整理该排在写完没人看的新整理前面。
  const scored = new Map();
  let archived = 0;
  const alive = [];
  for (const page of list) {
    const st = resolveReviewStage(page, { now, config: cfg });
    scored.set(page.id, st);
    if (st.stage === 'archived') { archived += 1; continue; } // 退后：不进常驻注入，但仍在 pages 里可检索
    alive.push(page);
  }
  alive.sort((a, b) => {
    const sa = scored.get(a.id)?.score || 0;
    const sb = scored.get(b.id)?.score || 0;
    if (Math.abs(sa - sb) > 1e-9) return sb - sa;
    if (a.at && b.at && a.at !== b.at) return b.at - a.at;
    return a.id < b.id ? -1 : 1;
  });
  const used = [];
  const omitted = [];
  let chars = 0;
  for (const page of alive) {
    if (used.length >= cfg.maxInjected) { omitted.push({ id: page.id, reason: 'maxInjected' }); continue; }
    // [localpatch:anchor-affect] 带滋味：一行标题就知道这块记忆是冷是暖、什么滋味。
    //   没成员数据就只给标题——不编造情感（宁可少一个标注，不假装有感觉）。
    let affect = page.affect && typeof page.affect === 'object' ? page.affect : null;
    if (!affect && cfg.showAffect) {
      affect = summarizeReviewAffect(page, records, { now, config: cfg });
    }
    const tag = cfg.showAffect && affect && affect.label ? `（${affect.label}）` : '';
    // [localpatch:anchor-meta] 元数据只在 showMeta 开时显示，且只显示她自己写的部分。
    const meta = cfg.showMeta ? metaLabelOf(page) : '';
    const line = `· ${page.period ? `${page.period} ` : ''}${meta ? `[${meta}] ` : ''}${page.title}${tag}`;
    const st = scored.get(page.id);
    used.push({ id: page.id, title: page.title, line, affect: affect ?? null, score: st?.score ?? 0 });
    chars += line.length + 1;
  }
  return { lines: used.map((u) => u.line), used, omitted, chars, block: cfg.budgetBlock, archived };
}

/** [localpatch:anchor-meta] 她写的元数据拼成短标签（场景·人物·关系），没有就空串。 */
export function metaLabelOf(page) {
  const parts = [];
  const scene = String(page?.scene ?? '').trim();
  if (scene) parts.push(scene);
  const persons = (Array.isArray(page?.persons) ? page.persons : []).map((x) => String(x ?? '').trim()).filter(Boolean);
  if (persons.length) parts.push(persons.slice(0, 3).join('、'));
  const rel = String(page?.relation ?? '').trim();
  if (rel) parts.push(rel);
  return parts.join('·');
}

/**
 * [localpatch:anchor-affect-snapshot] 写入时把滋味算好、存进整理稿。
 * 宿主在 review_write 落盘前调一次：
 *   const page = stampReviewAffect(draft, records, { now, config });  → 再 normalizeReviewPage(page)
 * 没有成员记录时返回原稿（不编造滋味）；affect 已存在则不覆盖（改写时保留原味）。
 * @param {object} draft  整理稿草稿（含 memberIds）
 * @param {Array} records 当时的原文记录
 */
export function stampReviewAffect(draft, records = [], { now = Date.now(), config = {} } = {}) {
  const src = draft && typeof draft === 'object' ? { ...draft } : {};
  if (src.affect && typeof src.affect === 'object') return src;
  const affect = summarizeReviewAffect(src, records, { now, config });
  return affect ? { ...src, affect: { ...affect, at: now } } : src;
}

// ══════════════════════════════════════════════════════════════════════════
// [localpatch:review-venue] 跨场地整理：让「会被丢掉」这件事可见（2026-12-09 用户选方案 1）
//   现状：图式注入用 filterSchemasByVisible，要求**全部成员可见**才留 —— 严格且零泄露。
//   代价：一页整理如果引用了私聊 + 群两种记忆，在任何场地都不可见，而且**静默消失**。
//   本节只做「判据 + 提示」：她写的时候就知道这页会被丢，可以当场改成两页。
//   不做任何放宽 —— 放宽（任一可见）会让私聊措辞漏进群、QQ 措辞漏进 B站。
// ══════════════════════════════════════════════════════════════════════════

/** 一条记忆属于哪个场地：优先 conversationKey（private:1 / group:99），退回 platform+scope。 */
export function venueOfRecord(rec) {
  const ck = String(rec?.conversationKey ?? '').trim();
  if (ck) return ck;
  const platform = String(rec?.platform ?? '').trim() || 'unknown';
  const scope = String(rec?.scope ?? '').trim();
  return scope ? `${platform}:${scope}` : platform;
}

/** 场地 id 转人话：「private:1」→「私聊 1」，「group:99」→「群 99」。 */
export function venueLabel(venue) {
  const v = String(venue ?? '').trim();
  const m = /^(private|group|pet|bili)(?::(.*))?$/.exec(v);
  if (!m) return v || '未知场地';
  const kind = { private: '私聊', group: '群', pet: '桌宠', bili: 'B站' }[m[1]] ?? m[1];
  const tail = m[2] ? ` ${m[2]}` : '';
  return `${kind}${tail}`;
}

/**
 * 判一页整理是否跨场地（只算不写；纯函数）。
 * @param {string[]} memberIds 这一页引用的记忆 id
 * @param {Array} records 记忆卡的记录（用来查每条属于哪个场地）
 * @returns {{ mixed:boolean, venues:Array<{venue,label,count}>, venueCount:number, resolved:number, missing:number }}
 *   mixed=true → 注入时整页会被 filterSchemasByVisible 丢掉；missing = 查不到的成员数（不知道场地，不参与判断）
 */
export function reviewVenueMismatch(memberIds, records = [], { maxExamples = 3 } = {}) {
  const ids = new Set((Array.isArray(memberIds) ? memberIds : []).map(String).filter(Boolean));
  if (!ids.size) return { mixed: false, venues: [], venueCount: 0, resolved: 0, missing: 0 };
  const byVenue = new Map();
  let resolved = 0;
  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec) continue;
    const id = String(rec.id ?? '');
    if (!ids.has(id)) continue;
    resolved += 1;
    const venue = venueOfRecord(rec);
    byVenue.set(venue, (byVenue.get(venue) || 0) + 1);
  }
  const venues = [...byVenue.entries()]
    .map(([venue, count]) => ({ venue, label: venueLabel(venue), count }))
    .sort((a, b) => b.count - a.count);
  return {
    mixed: venues.length > 1,
    venues: venues.slice(0, Math.max(1, Math.floor(Number(maxExamples) || 3))),
    venueCount: venues.length,
    resolved,
    missing: ids.size - resolved,
  };
}

/**
 * 生成给她的提示（review_write 的返回里带出来）；不跨场地 / 判断不了场地时给空串。
 * 语气按她的写法：不训人，说清后果和两条出路。
 */
export function reviewVenueHint(mismatch) {
  const m = mismatch && typeof mismatch === 'object' ? mismatch : null;
  if (!m || m.mixed !== true) return '';
  const places = (m.venues || []).map((v) => v.label).filter(Boolean);
  const where = places.join('、');
  return `这页引用了 ${m.venueCount} 个不同场地的记忆（${where}），注进提示词时整页会被丢掉——`
    + '要么拆成两页各写一边，要么只引用同一个场地的记忆。';
}

/**
 * 「打开」一个锚点：按需返回正文（支持分段）。
 * @param {object} opts { pages, docs?, id, offset=0, limit }
 * @returns {{ ok, title, text, offset, nextOffset, totalChars, reason }}
 */
export function expandReviewAnchor({ pages = [], id = '', offset = 0, limit, config = {} } = {}) {
  const cfg = normalizeReviewConfig(config);
  const want = String(id ?? '').trim();
  const page = (Array.isArray(pages) ? pages : [])
    .map((p) => normalizeReviewPage(p, cfg))
    .filter((r) => r.ok)
    .map((r) => r.page)
    .find((p) => p.id === want);
  if (!page) {
    return {
      ok: false, title: '', text: '', offset: 0, nextOffset: 0, totalChars: 0,
      sourceChars: 0, hasSource: false, reason: 'not-found',
    };
  }
  const start = Math.max(0, Math.floor(Number(offset) || 0));
  const ask = clampInt(limit, cfg.expandLimit, 20, cfg.expandHardLimit);
  const sourceText = String(page.sourceText ?? '').trim();
  // [localpatch:review-source] 打开印象：正文在前，原文参考跟在下面，一起按字数分段展开。
  const body = sourceText ? `${page.body}\n\n【原文参考】\n${sourceText}` : page.body;
  if (start >= body.length) {
    return {
      ok: true, title: page.title, text: '', offset: start, nextOffset: 0, totalChars: body.length,
      sourceChars: sourceText.length, hasSource: !!sourceText, reason: 'past-end',
    };
  }
  const text = body.slice(start, start + ask);
  const next = start + text.length;
  return {
    ok: true,
    title: page.title,
    text,
    offset: start,
    nextOffset: next < body.length ? next : 0,
    totalChars: body.length,
    sourceChars: sourceText.length,
    hasSource: !!sourceText,
    reason: '',
    period: page.period,
  };
}

/**
 * [localpatch:anchor-meta] 适配层：整理稿 → memory-find 的文档形状。
 * 为什么要有：memory-find 要 { kind, text, at, scene, persons }，整理稿是
 * { body, period, memberIds, scene, persons }。没有这一层，每个调用方都要自己拼，
 * 漏 at 或 scene 就静默丢过滤能力（2026-12-09 自查出的缺口）。
 * @param {Array} pages 整理稿
 * @param {object} [opts] { kind='review', config }
 * @returns {Array<{id,kind,title,text,at,scene,persons,period}>}
 */
export function reviewPagesToDocs(pages = [], { kind = 'review', config = {} } = {}) {
  const cfg = normalizeReviewConfig(config);
  return (Array.isArray(pages) ? pages : [])
    .map((p) => normalizeReviewPage(p, cfg))
    .filter((r) => r.ok)
    .map((r) => r.page)
    .map((page) => ({
      id: page.id,
      kind,
      title: page.title,
      text: page.body,
      // 没有 at 时用 0——findDocuments 的时间窗只在 at>0 时才过滤，不会把无时间的条目误杀
      at: page.at,
      scene: page.scene,
      persons: page.persons,
      period: page.period,
    }));
}

/**
 * [localpatch:review-as-schema] 整理稿 → 图式（2026-12-09 用户指出的缺口）。
 *
 * 为什么该接：整理稿本身就是「从很多条零碎记忆里提炼出来的模式」——那正是图式要的东西。
 * 而 buildSchemas 是从**原文**聚类，属于让机器重新聚一遍；她已经聚好了，不该被忽略。
 *
 * 与机器图式的区别（必须标出来）：
 *   source: 'review'     ← 她的整理，不是机器聚类
 *   confidence: 0.6      ← 低于机器图式的 0.8：主观层，可能有美化/记错
 *   centroid: 她写的标题  ← 她的话比机器聚出的碎片更像「印象」
 * 冲突时原文优先，整理稿作为「她的理解」单列——与「主观层可改、客观层不可改」同一条纪律。
 *
 * @returns {Array<{id,centroid,memberIds,memberCount,weight,source,confidence,period,reviewedAt}>}
 */
// ══════════════════════════════════════════════════════════════════════════
// [localpatch:review-cue] 会话整理 = **会话结束后**，用自己的话写（2026-12-11 用户定义）
//
// 与另外两件事分清（三者不要互相顶替）：
//   日记      一天一篇，记「今天发生了什么」—— 事实层，按天翻
//   会话整理  一次会话结束后，用自己的话写「聊了什么、我想明白什么、哪句没说出口」
//             —— 理解层，按**会话结束**触发（不是按钟点，也不是潜水前）
//   锚点      整理稿的标题；注入只给标题，正文按需打开
//
// 之前接错的地方：整理候选挂在 `preSleepMoment`（= 准备潜水/沉睡）上，
// 于是「中午潜水」也会提示她整理，而真正的会话结束反而可能什么都没发生。
// ══════════════════════════════════════════════════════════════════════════

// [2026-12-19 用户纠正] 每次会话收尾都要提示；不再有 30 分钟冷却、每日 6 次上限，
// 也没有「六小时没等到唤醒就作废」的闸门。REVIEW_CUE 保留导出只为兼容旧调用方，
// 现在没有任何时间配额字段。
export const REVIEW_CUE = Object.freeze({});

/**
 * 把「上一回收尾到这一回收尾」的会话对话原样排成文字，交给收尾提示一起摆出。
 * 不是挑出来的条目，也不经过候选权重：这段会话说过的话按时间顺序全都在。
 * 判据只认消息时间；没有说话、全是空文本的消息跳过。
 * @param {Array<{text?:string,plain?:string,time?:number,at?:number,sender?:string,
 *   ownerLabel?:string,isSelf?:boolean}>} messages
 * @param {{since?:number}} [opts] since = 上一回收尾的时刻；更早的消息归上一段
 * @returns {string}
 */
export function formatReviewTranscript(messages = [], { since = 0 } = {}) {
  const floor = Number(since) || 0;
  const rows = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;
    const rawTime = m.time ?? m.at;
    const t = typeof rawTime === 'number' ? rawTime : Date.parse(String(rawTime ?? ''));
    if (!Number.isFinite(t) || t <= 0) continue;
    if (floor && t <= floor) continue;
    const body = String(m.plain ?? m.text ?? '').trim();
    if (!body) continue;
    const ownerLabel = String(m.ownerLabel ?? '').trim();
    const ownerName = ownerLabel && ownerLabel !== '我' ? ownerLabel.replace(/[（(].*$/, '').trim() : '';
    const speaker = m.isSelf
      ? '我'
      : (ownerName || String(m.sender ?? '').trim() || '对方');
    const d = new Date(t);
    const p = (n) => String(n).padStart(2, '0');
    rows.push({
      time: t,
      line: `[${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}] ${speaker}：${body}`,
    });
  }
  // 两个来源（本段实时缓冲 + recentMessages 兜底）在合并时并不是同一条时间线，
  // 必须在输出前按时间排一次；同一毫秒的消息保留原顺序。
  return rows
    .sort((a, b) => a.time - b.time)
    .map((row) => row.line)
    .join('\n');
}

/**
 * 会话结束 → 该不该提示她写一条整理。
 * 每次收尾都提示（还没有这一篇整理时）；是否真的有新对话可配由桥接在 arm 时判。
 * @param {{closedAt,lastReviewAt,now}} t
 * @returns {{cue:boolean, reason:string, line:string}}
 */
export function sessionCloseReviewCue({
  closedAt = 0, lastReviewAt = 0, now = Date.now(),
} = {}) {
  const closed = Number(closedAt) || 0;
  const at = Number(now) || Date.now();
  if (!closed) return { cue: false, reason: 'no-close', line: '' };
  if (closed > at) return { cue: false, reason: 'future', line: '' };
  if (Number(lastReviewAt) >= closed) return { cue: false, reason: 'already-reviewed', line: '' };
  return {
    cue: true,
    reason: 'session-closed',
    // [2026-12-11 用户纠正] 不列条目。原来写「今天聊了什么、我明白了什么、哪句没说出口」，
    //   那是把整理变成了任务清单——她要的是**用她自己的想法写感受**，写多写少都行。
    //   提示语只做一件事：告诉我们可以写，不规定写什么。
    // [2026-12-19 用户改名] 「会话整理/整理稿」改称「会话印象/印象」：她留下的是一段理解，不是任务清单。
    //   写与不写是这段对话的分岔：写了就留下印象；不写，这段原文才作为普通记忆进去。
    line: '【这段聊完了】如果心里还剩点什么，就随手写两句吧——'
      + '写得乱没关系，写一半也没关系，不用总结，也不用交代清楚。'
      + '（写进 review_write 就是你的记忆锚点，正文另存、原文会留在锚点下面作参考；标题会作为普通记忆进短时记忆；不写，这段原文会作为普通记忆慢慢淡下去）',
  };
}

// ══════════════════════════════════════════════════════════════════════════
// [localpatch:memory-hooks] 记忆钩子：把「记忆」也变成可注入的一行索引（2026-12-11 用户拍板）
//
// 为什么：注入里的密度取决于**能看见多少条钩子**，不是塞多少字。
//   原先只有整理稿能进锚点，而她一个多月只写了 2 篇 → 密度接近 0。
//   现在每条够格的记忆也能出一行：`· 12-09 他说桥接是他自己的事（原文·苦·QQ私聊）`
//   原文一个字都不进注入，要看再打开。
//
// 纪律（与「标题归她」不冲突）：
//   · 记忆的钩子是**原文开头截取**，不是系统编的标题；一条记忆 + 她当时接的那句
//     直接写在同一行里，整理稿标题后标 `我写的`——两处都不再贴「原文」这种来源标签
//     （2026-12-12 用户：「不是全部加一个原文在旁边」）。
//   · 权重不混用：记忆用 W 归一（W/10），整理稿用 reviewAnchorScore/2.5，
//     各自归一到 0~1 再排序——否则整理稿会永远垫底或永远压顶。
//   · 滋味同口径：复用 flavorOf + 时间衰减（45 天半程），不另写一套。
// ══════════════════════════════════════════════════════════════════════════

export const HOOK_DEFAULTS = Object.freeze({
  // [2026-12-11 真机数据校准] 原 40/0.5，实测 33 行「一墙标题」，
  //   且 minWeight 0.5 把「好」「这就想念它啦」这种认不出是哪件事的也放进来了。
  //   三条一起收紧：行数上限治一墙、字数下限治无信息、W 略提配合。
  maxHooks: 16,        // 最多 16 行（多了像一墙；想看更多靠打开后翻）
  hookChars: 32,       // 钩子取原文前 32 字（2026-12-12 用户：24 字太短，像摘要不像原话）
  replyChars: 20,      // 她当时接的那句，取前 20 字（句读优先截，不硬切半个词）
  minChars: 8,         // 正文短于 8 字不进索引——短到看不出是什么事
  minWeight: 0.6,      // W 低于此不进索引
  includeStages: ['staging', 'long'],
  sceneTag: true,      // 是否带场景标签
});

/**
 * [localpatch:full-time] 完整时间格式（2026-12-11 用户拍板）：`2026-12-01 18:00`。
 *
 * 为什么不用 toISOString().slice(5,10)：
 *   · 那是 **UTC** 的月日——本地 01:00 的事会标成前一天
 *   · 只有月日没有时刻，看不出先后（用户原话：按完整的时间来）
 *   · 多处各写一份 slice 就会像旧「去重窗口」那样漂成几套口径
 * 用本地时区（与 dayKeyOf 同口径），所有「给人看的时间」共用这一个。
 */
export function stampOf(ts) {
  const at = Number(ts) || 0;
  if (!at) return '';
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 钩子文本清洗：剥 markdown 残留与分隔符，压空白。 */
export function cleanHookText(raw) {
  return String(raw ?? '')
    .replace(/\*{1,2}|`{1,3}|^#{1,6}\s?|>\s?/g, '')      // markdown 残留
    .replace(/^[\s—·\-|_=~]+|[\s—·\-|_=~]+$/g, '')    // 首尾分隔符串
    .replace(/\s+/g, ' ')
    .trim();
}

/** 记忆 → 场景标签（QQ私聊 / QQ群 / B站 / 桌宠 / 共用）。 */
export function sceneLabelOf(record) {
  const platform = String(record?.platform ?? '').trim();
  const key = String(record?.conversationKey ?? '');
  if (platform === 'bili') return 'B站';
  if (platform === 'pet') return '桌宠';
  if (platform === 'qq') return key.startsWith('group:') ? 'QQ群' : 'QQ私聊';
  return '共用';
}

/** 单条记忆的滋味（与整理稿同口径，只是成员只有一个）。 */
export function recordAffect(record, { now = Date.now(), config = {} } = {}) {
  const cfg = normalizeReviewConfig(config);
  const w = Math.max(0, Number(record?.weight) || 0);
  const conf = record?.confidence === undefined || record?.confidence === null || record?.confidence === ''
    ? 1 : clamp01(record.confidence);
  const c = w * conf;
  if (c <= 0) return null;
  const vp = clamp01(record.eValencePos ?? record.vp);
  const vn = clamp01(record.eValenceNeg ?? record.vn);
  const intensity = clamp01(record.eIntensity ?? record.intensity ?? 0.5);
  const rawWarmth = clamp11((c * (vp - vn) * intensity) / c);
  const at = Number(record.at) || Date.parse(record.createdAt ?? '') || 0;
  const decay = at > 0 ? Math.pow(0.5, Math.max(0, now - at) / 86_400_000 / cfg.affectDecayDays) : 1;
  const warmth = Math.round(clamp11(rawWarmth * decay) * 100) / 100;
  const arousal = clamp01(record.eArousal ?? record.arousal ?? intensity);
  const flavor = flavorOf(rawWarmth, arousal);
  const temp = warmth > 0.15 ? '暖' : warmth < -0.15 ? '冷' : '温';
  return { warmth, flavor, label: `${temp}·${flavor}`, count: 1 };
}

/**
 * [localpatch:person-key] 认人钥匙（2026-12-11 用户定的地基）：
 *
 * 「认人是一个信息锚点，这是最重要的钥匙，可以决定精准回答和注入。」
 * 三把钥匙的分工：
 *   场景（在哪）→ 决定她该怎么反应        （notes 场景规则）
 *   公开/私密  → 决定她能发什么            （redact / 可见性）
 *   **认人（跟谁）→ 决定她先想起什么**     （本函数：跟她正说话的人相关的事优先浮上来）
 *
 * 匹配口径：这条记忆是**TA 说的**（senderId 相同）或**发生在当前会话**（conversationKey 相同）。
 * 命中 → **第一梯队**：关于眼前这个人的事先上（按 W 排），
 *       剩余名额再给别人的事（也按 W 排）。
 *       不是过滤——她也会想起跟别人有关的事，只是「跟眼前这个人有关的」先浮现。
 *       （2026-12-11 实测教训：×1.5 的加分不够——W 2 的他的事 ×1.5=0.3，
 *        仍排在 W 6 的别人的事后面，认人等于没认。）
 */
export function involvesPerson(record, person) {
  if (!person || typeof person !== 'object') return false;
  const sender = String(person.senderId ?? person.id ?? '').trim();
  const key = String(person.conversationKey ?? person.key ?? '').trim();
  if (!sender && !key) return false;
  const rec = record && typeof record === 'object' ? record : {};
  if (sender && String(rec.senderId ?? '').trim() === sender) return true;
  if (key && String(rec.conversationKey ?? '').trim() === key) return true;
  return false;
}

/**
 * [localpatch:smart-cut] 截断优先落在句读上（2026-12-12 真机看到「别一刀砍成白纸。该删的是那种「…」很别扭）。
 * 窗口里最后一个句号/逗号如果不太靠前，就切在那儿；否则硬切。自然语言（拉丁词）另做词边界回退。
 */
export function cutSmart(text, max) {
  const s = String(text ?? '');
  const cap = Math.max(2, Math.floor(Number(max) || 2));
  if (s.length <= cap) return s;
  const win = s.slice(0, cap - 1);
  let cut = win.length;
  // ① 句读优先：句末标点 > 逗号顿号
  for (const marks of [['。', '！', '？', '；'], ['，', '、']]) {
    const p = Math.max(...marks.map((c) => win.lastIndexOf(c)));
    if (p >= Math.floor(cap * 0.5)) { cut = p + 1; break; }
  }
  // ② 没有句读可切：别把拉丁词切一半
  if (cut === win.length) {
    const wordy = /[\p{L}\p{N}]/u;
    while (cut > Math.ceil(cap * 0.6) && wordy.test(win[cut - 1] ?? '') && wordy.test(win[cut] ?? '')) cut -= 1;
  }
  return `${s.slice(0, cut).trimEnd()}…`;
}

/**
 * 记忆 → 钩子列表（已按归一分数排序）。
 * @param {Array} records 记忆卡记录
 * @returns {Array<{id,hook,source:'record',score,weight,affect,scene,at}>}
 */
export function memoryHooks(records = [], { now = Date.now(), config = {}, person = null, privacy = '', ownerId = '', ...opts } = {}) {
  records = currentMemoryRecords(records);
  const o = { ...HOOK_DEFAULTS, ...(opts && typeof opts === 'object' ? opts : {}) };
  const stages = new Set(Array.isArray(o.includeStages) ? o.includeStages : HOOK_DEFAULTS.includeStages);
  const maxChars = Math.max(6, Math.floor(Number(o.hookChars) || HOOK_DEFAULTS.hookChars));
  const out = [];
  const minChars = Math.max(0, Math.floor(Number(o.minChars) ?? HOOK_DEFAULTS.minChars));
  // [localpatch:hooks-privacy] 私密筛选（2026-12-11 用户拍板 + 一个例外）：
  //   公开场合（群聊等）不出「跟别人的私聊」——那是私密层的东西。
  //   例外（用户原话「我的名字（主人/伙伴）」）：**主人例外**——涉及主人的记录
  //   不受私密筛选。主人这个身份本来就全局公开（身份底座全局注入「你的主人是土豆」），
  //   所以关于他的事在群里浮现不算泄露；被保护的是「跟别人的私聊内容」。
  const ownerExempt = (rec) => {
    const owner = String(ownerId ?? '').trim();
    if (!owner) return true;   // 没配主人 QQ：不做私密筛选（宁可不筛，不误伤）
    if (String(rec.senderId ?? '').trim() === owner) return true;
    if (String(rec.conversationKey ?? '').trim() === `private:${owner}`) return true;
    return false;
  };
  // [localpatch:hooks-privacy 2026-12-11 二次修正] 用户原话：
  //   「在群里她也知道之前其他的地方的事情，不过场景群聊（不是私密的地方这个钥匙就不对），
  //    她知道不该说（如果我要求的话可以例外）」
  //   → **不硬筛**：硬筛会让她在群里「真的忘了」那些事，而她要的是「知道但不说」。
  //   改成标记：privateMark 交给 composeAnchorLines 单独成组并给一句规则。
  const isPublic = privacy === 'public';
  const privacyMode = String(o.privacyMode ?? 'mark');   // 'mark'（默认）| 'filter'（真敏感时）
  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec) continue;
    // [localpatch:review-anchor-memory] 记忆锚点已是记忆卡里的普通记录，由记忆卡/整理稿专用段
    //   展示；这里不再把它的标题当成普通原文钩子重复排进【这几件还记得】。
    if (rec.source === 'review-anchor' || rec.kind === 'review-anchor') continue;
    const w = Math.max(0, Number(rec.weight) || 0);
    if (w < Number(o.minWeight)) continue;
    if (!stages.has(stageOf(rec))) continue;
    const key = String(rec.conversationKey ?? '');
    const isOtherPrivate = isPublic && !ownerExempt(rec) && key.startsWith('private:');
    // filter 模式：真敏感场景才硬筛（默认不用）
    if (isOtherPrivate && privacyMode === 'filter') continue;
    // [2026-12-11 实机] 垃圾文本清洗：
    //   · 剥 markdown 残留（** ` > 等）与分隔符行（— — 2026-12-9 — —）
    //   · 有效字（去空白/标点/符号）≥ minChars 才算有信息
    //   · 截断按词边界回退，不把「没 t」这种半个词留在一行里
    const text = cleanHookText(String(rec.text ?? rec.gist ?? ''));
    // 有效字排除数字：纯日期/时间戳行（— — 2026-12-9 — — 17:11）剥掉数字就什么都不剩
    const effective = text.replace(/[\s\p{P}\p{N}]+/gu, '');
    if (effective.length < minChars) continue;
    let hook = cutSmart(text, maxChars);
    // [2026-12-12 用户定义] 锚点里要的是「原记忆 + 她当时说的那句」，
    //   **不是**给每条后面统一贴一个「原文」标签（用户原话见 docs/PITFALLS #185）。
    //   她说的话取 record.botReply——一问一答里并进去的那句（core/memory-card.js:4507 起）。
    const replyRaw = cleanHookText(String(rec.botReply ?? ''));
    const replyMax = Math.max(4, Math.floor(Number(o.replyChars) || HOOK_DEFAULTS.replyChars));
    const reply = cutSmart(replyRaw, replyMax);
    const rawScore = Math.min(1, w / 10);   // W 归一到 0~1（与整理稿的 /2.5 对齐）
    const score = Math.min(1, involvesPerson(rec, person) ? rawScore * 1.5 : rawScore);
    // [localpatch:anchor-speaker] 说话人要写出来（2026-12-12 用户：「一些地方没有名字」）。
    //   记忆卡那边已经是 `土豆说「…」 → 我回「…」`，锚点这边很多行只有原话没指名，
    //   同一份提示词里两种写法，读起来像两批不同来源的碎片。
    //   名字取 record.speaker（实测 1171 条是「土豆」，267 条 isSelf 写「我」）；
    //   正文自己已经以名字开头的（`土豆说「…」`）不再前置，免成「土豆说「土豆说…」」。
    const whoRaw = String(rec.isSelf ? '我' : (rec.speaker ?? '')).trim();
    const who = whoRaw && !text.startsWith(whoRaw) ? whoRaw : '';
    out.push({
      id: String(rec.id ?? ''),
      hook,
      reply,                                    // 她当时接的那句（没有就是空串）
      who,                                      // 原话是谁说的（已自带名字时为空串）
      source: 'record',
      personHit: involvesPerson(rec, person),   // 可观测：这行是不是因为认人才靠前
      privateMark: isOtherPrivate,              // 私底下的事：她知道，但群聊里不主动提
      score,
      weight: w,
      affect: recordAffect(rec, { now, config }),
      scene: o.sceneTag ? sceneLabelOf(rec) : '',
      at: Number(rec.at) || Date.parse(rec.createdAt ?? '') || 0,
    });
  }
  // 认人是主钥匙：命中的人相关记忆排第一梯队，其余按 W 补位
  out.sort((a, b) => (Number(b.personHit) - Number(a.personHit)) || (b.score - a.score) || (b.at - a.at));
  return out.slice(0, Math.max(1, Math.floor(Number(o.maxHooks) || HOOK_DEFAULTS.maxHooks)));
}

/**
 * 把「她写的整理稿」与「记忆钩子」合成注入行（2026-12-11 用户要的落地形态）。
 * 格式：· 12-10 修电脑那晚（我写的·暖·甜）
 *       · 12-09 他说桥接是他自己的事 → 我：那我不管了（苦·QQ私聊）
 * @returns {{ lines: string[], chars: number, used: {pages:number, records:number} }}
 */
export function composeAnchorLines({ pages = [], records = [], config = {}, now = Date.now(), maxChars = 1200, person = null, privacy = '', ownerId = '', allowPrivateMention = false, maxHooks = HOOK_DEFAULTS.maxHooks, privateReserve = 3 } = {}) {
  const cfg = normalizeReviewConfig(config);
  const budget = Math.max(120, Math.floor(Number(maxChars) || 1200));
  // [localpatch:hooks-reserve] 2026-12-12 主人拍板修两个真 bug：
  //   ① 这个函数签名收了 maxHooks，但一直没往下传 → 传什么都不生效（永远 16 行）。
  //   ② 排序是 (personHit → score)，说话人=主人时 16 格全被「他的事」占满，
  //      私密组（【这些是私底下的事】）永远轮不到输出 → 钥匙③静默失效。
  //   修法：多取 reserve 条给私密组垫底，正常组让出名额；没私密组时行为与原来一致。
  const hookCap = Math.max(1, Math.floor(Number(maxHooks) || HOOK_DEFAULTS.maxHooks));
  const reserve = Math.max(0, Math.min(hookCap, Math.floor(Number(privateReserve) || 0)));
  const items = [];
  // [localpatch:review-anchor-memory] 记忆锚点优先从记忆卡的普通记录里来：它已经按普通权重/阶段
  //   过日子（W 低于记忆卡可见线就自然不出现），正文和原文仍在 review-pages.json。
  //   还没被维护同步到的页再按标题兜底，按 id 去重，保证刚写完的锚点当场看得见。
  const anchorIds = new Set();
  const anchorStages = new Set(HOOK_DEFAULTS.includeStages);
  const anchorMinWeight = Number(HOOK_DEFAULTS.minWeight);
  for (const rec of Array.isArray(records) ? records : []) {
    if (!rec || (rec.source !== 'review-anchor' && rec.kind !== 'review-anchor')) continue;
    const pageId = String(rec.sourceId ?? '').trim();
    // 先登记 pageId：这条锚点即使已经沉下去，也不该让旧页面兜底把它重新捞出来。
    if (pageId) anchorIds.add(pageId);
    if (rec.forgetState === 'forgotten') continue;
    if ((Number(rec.weight) || 0) < anchorMinWeight) continue;
    if (!anchorStages.has(stageOf(rec))) continue;
    const at = Number(rec.at) || Date.parse(rec.createdAt ?? '') || 0;
    const day = stampOf(at);
    const title = String(rec.title ?? rec.text ?? '').trim().slice(0, 30);
    if (!title) continue;
    const affect = recordAffect(rec, { now, config: cfg });
    const meta = affect?.label ? `·${affect.label}` : '';
    items.push({
      source: 'memoryAnchor', id: String(rec.id ?? ''), at,
      score: Math.min(1, (Number(rec.weight) || 0) / 10),
      text: `· ${day ? `${day} ` : ''}${title}（记忆锚点${meta}）`,
    });
  }
  for (const pg of Array.isArray(pages) ? pages : []) {
    if (!pg || !String(pg.title ?? '').trim()) continue;
    const pageId = String(pg.id ?? '');
    if (anchorIds.has(pageId)) continue;
    const st = reviewAnchorScore(pg, { config: cfg, now });
    const at = Number(pg.createdAt ? Date.parse(pg.createdAt) : 0) || Number(pg.at) || 0;
    const day = stampOf(at);
    const affect = pg.affect && typeof pg.affect === 'object' ? pg.affect.label ?? '' : '';
    items.push({
      source: 'page', id: pageId, at,
      score: Math.min(1, (Number(st?.score) || 0) / 2.5),
      text: `· ${day ? `${day} ` : ''}${String(pg.title).trim().slice(0, 30)}（记忆锚点${affect ? `·${affect}` : ''}）`,
    });
  }
  const privateItems = [];
  // 取全部候选再截断：memoryHooks 的 personHit 排序会把「别人的私聊」压到很后面，
  // 先按 hookCap 截断就永远轮不到它（实测 20 条主人相关 + 1 条私密 → 私密组消失）。
  const hookScanAll = (Array.isArray(records) ? records.length : 0) + 1;
  for (const hk of memoryHooks(records, { now, config: cfg, person, privacy, ownerId, maxHooks: hookScanAll })) {
    const day = stampOf(hk.at);
    // [2026-12-12 用户拍板] 不再给每条统一贴「原文」标签——那只是在说「这是原话」，
    //   而锚点要的是**那条原话本身 + 她当时接的那句**（见 PITFALLS #185）。
    //   一行读下来：`· 11-16 00:49 土豆说「…」 → 我：「行吧，这名字我认了」（温·平·QQ私聊）`
    const meta = [hk.affect?.label, hk.scene].filter(Boolean).join('·');
    const said = hk.reply ? ` → 我：${hk.reply}` : '';
    const tail = meta ? `（${meta}）` : '';
    // 说话人写在原话前面（与记忆卡同一口径）；已经带名字的 hk.who 是空串，不再重复。
    //   钩子文本里可能残留半对引号（清洗只剥 markdown，不配对「」），
    //   直接再包一层会得到「小回光」是我自己…这种断句，所以先去掉原引号再统一包。
    const lead = hk.who ? `${hk.who}说` : '';
    const body = hk.who ? `「${String(hk.hook).replace(/[「」]/g, '')}」` : hk.hook;
    const item = {
      source: 'record', id: hk.id, at: hk.at, score: hk.score, personHit: hk.personHit === true,
      text: `· ${day ? `${day} ` : ''}${lead}${body}${said}${tail}`,
    };
    if (hk.privateMark === true && allowPrivateMention !== true) privateItems.push(item);
    else items.push(item);
  }
  // 认人是主钥匙：命中的人相关记忆第一梯队（memoryHooks 内已排过，
  // 但这里合并 pages 后重排——必须同样以 personHit 为先，否则把它冲掉。
  // 2026-12-11 实测教训：这里漏了，导致「认了人等于没认」。）
  items.sort((a, b) => (Number(b.personHit || 0) - Number(a.personHit || 0)) || (b.score - a.score) || (b.at - a.at));
  // [localpatch:hooks-reserve] 私密组有内容时，正常组让出名额（上限仍是 maxHooks 条）。
  const privateSlots = privateItems.length ? Math.min(privateItems.length, reserve) : 0;
  // [2026-12-11 用户拍板] 两个来源**分成两段、各自抬头**：
  //   【我整理过的】…（我写的）
  //   【这几件还记得】…（原文）
  // 不分的话，混排在同一列表里，以后读提示词会以为是同一类内容重复了两轮。
  // [2026-12-19 用户改名] 运行时可见的「整理稿」统一叫「会话印象/印象」；内部 store/工具名沿用 review。
  // [localpatch:review-anchor-memory] 用户 2026-12-19 定名：「会话印象」统一叫「记忆锚点」。
  const PAGES_HEAD = '【记忆锚点】';
  // [2026-12-12 用户拍板「加」] 抬头下面那一句是写给**她自己**的工具提醒：说「打开」+标题，
  //   review_open 就能按标题翻到那篇。12-11 收编进 core 时被当成说明文字丢了，她也就少了这条线索。
  // 代价：整理稿标题 10~20 字，这句固定 26 字；只在真有整理稿且预算够时出。
  const PAGES_HINT = '（想细看哪篇，说「打开」+标题，我按标题就能开）';
  const RECORDS_HEAD = '【这几件还记得】';
  // [2026-12-11 用户定义] 私底下的事单独成组 + 一句规则：她知道，但群里不主动提；
  //   主人要求时可以例外（allowPrivateMention=true → 并入正常组、不加规则句）。
  const PRIVATE_HEAD = '【这些是私底下的事】';
  const PRIVATE_HINT = '（我都记得。群聊里不主动提，别人问起来也不说；他要问，可以说。）';
  const lines = [];
  let chars = 0;
  let omitted = 0;
  const used = { pages: 0, records: 0 };
  let lastSource = '';
  let pagesHinted = false;
  // [2026-12-12 真机] 整理稿要单独留一格。它分数天生低（一篇 2 字数的标题 vs 16 条高 W 原话），
  //   挤进 items 再排序就永远落选——实机 1 篇整理稿 + 39 条 long 时 used.pages 恒为 0，
  //   【我整理过的】整段从没出现过，那句用法自然也没人看得见。
  //   pageSlots 默认 1（她写一篇就占一格，多写不给），budget 不够时与其他行一样让位。
  const hasAnchors = items.some((it) => it.source === 'page' || it.source === 'memoryAnchor');
  const pageSlots = hasAnchors ? 1 : 0;
  const normalCap = Math.max(1, hookCap - privateSlots - pageSlots);
  const pageItems = items.filter((it) => it.source === 'page' || it.source === 'memoryAnchor').slice(0, pageSlots);
  const recordItems = items.filter((it) => it.source !== 'page' && it.source !== 'memoryAnchor');
  const renderItems = [...pageItems, ...recordItems.slice(0, normalCap)];
  omitted += items.length - renderItems.length;
  for (const it of renderItems) {
    // 换组时先把抬头当独立一行放进去（不带 · 前缀，和内容行区分）
    if (it.source !== lastSource) {
      const head = (it.source === 'page' || it.source === 'memoryAnchor') ? PAGES_HEAD : RECORDS_HEAD;
      if (chars + head.length + 1 > budget) { omitted += 1; break; }
      lines.push(head);
      chars += head.length + 1;
      lastSource = it.source;
      // 第一次摆整理稿抬头时补那句用法；预算不够就先不给正文，抬头+提示一起让位
      if ((it.source === 'page' || it.source === 'memoryAnchor') && chars + PAGES_HINT.length + 1 <= budget) {
        lines.push(PAGES_HINT);
        chars += PAGES_HINT.length + 1;
        pagesHinted = true;
      }
    }
    if (chars + it.text.length + 1 > budget) { omitted += 1; continue; }
    lines.push(it.text);
    chars += it.text.length + 1;
    used[(it.source === 'page' || it.source === 'memoryAnchor') ? 'pages' : 'records'] += 1;
  }
  // 私密组：正常内容之后追加（她知道，但规则句说明不主动提）
  let privateCount = 0;
  if (privateItems.length) {
    const hintLine = `${PRIVATE_HEAD}${PRIVATE_HINT}`;
    // 上限：总数不超过 hookCap（正常组已经让出 privateSlots 个名额）
    const privateToRender = privateItems.slice(0, Math.max(0, hookCap - used.records));
    omitted += privateItems.length - privateToRender.length;
    // 没有名额（或预算不够）就**不摆抬头**——抬头下面一条都没有，她读了会以为自己在忘事
    if (privateToRender.length && chars + hintLine.length + 1 <= budget) {
      lines.push(hintLine);
      chars += hintLine.length + 1;
      for (const it of privateToRender) {
        if (chars + it.text.length + 1 > budget) { omitted += 1; continue; }
        lines.push(it.text);
        chars += it.text.length + 1;
        privateCount += 1;
        used.records += 1;   // 私密组也是「她记得的事」，计入总数（否则密度判据少算）
      }
    } else {
      omitted += privateToRender.length;
    }
  }
  return {
    lines, chars, used, omitted, privateCount,
    hinted: pagesHinted,
    heads: { pages: PAGES_HEAD, records: RECORDS_HEAD, private: PRIVATE_HEAD },
    hints: { pages: PAGES_HINT, private: PRIVATE_HINT },
  };
}

// [localpatch:anchor-density] 密度观测（2026-12-11）
//
// 记忆钩子上线后，唯一要回答的问题是：**40 条是不是太多**。
// 没有数字只能凭感觉——所以每次注入记一行：多少条、分类计数、被预算挤掉几条。
// 与 promptBudgetDigest / stageDigest 同一套口径：超阈值立刻打 + 平时采样。
export const ANCHOR_ALERT = Object.freeze({
  maxLines: 16,     // 与 HOOK_DEFAULTS.maxHooks 同口径（2026-12-11 真机校准 40→16）
  minLines: 3,      // 低于这个说明密度不足（整理稿太少或 W 门槛太高）
  maxChars: 1200,
});

/**
 * @param {{lines:string[], chars:number, used:{pages:number,records:number}, omitted?:number}} result
 * @returns {{line:string, violations:string[], over:boolean}}
 */
export function anchorDensityDigest(result, { alert = ANCHOR_ALERT } = {}) {
  const cfg = { ...ANCHOR_ALERT, ...(alert && typeof alert === 'object' ? alert : {}) };
  const lines = Array.isArray(result?.lines) ? result.lines.length : 0;
  const chars = Number(result?.chars) || 0;
  const pages = Number(result?.used?.pages) || 0;
  const records = Number(result?.used?.records) || 0;
  const omitted = Number(result?.omitted) || 0;
  // [2026-12-11] 判「太多/太少」用**内容行数**（pages+records），
  // 不用 lines 总数——分组抬头（【我整理过的】【这几件还记得】）不该算进去。
  const content = pages + records;
  const violations = [];
  // 「太多」只判**原文钩子**（records）：整理稿是她写的、篇数天然少，不该被上限挤掉
  if (records > Number(cfg.maxLines)) violations.push(`records ${records}>${cfg.maxLines}（太多，像一墙标题）`);
  if (content > 0 && content < Number(cfg.minLines)) violations.push(`content ${content}<${cfg.minLines}（密度不足）`);
  if (chars > Number(cfg.maxChars)) violations.push(`chars ${chars}>${cfg.maxChars}`);
  const over = violations.length > 0;
  return {
    line: `[anchors] lines=${lines} content=${content} chars=${chars} pages=${pages} records=${records} omitted=${omitted}`
      + `${over ? ` ⚠ ${violations.join(', ')}` : ''}`,
    violations,
    over,
  };
}

export function reviewPagesToSchemas(pages = [], { config = {}, now = Date.now() } = {}) {
  const cfg = normalizeReviewConfig(config);
  const out = [];
  for (const raw of Array.isArray(pages) ? pages : []) {
    const r = normalizeReviewPage(raw, cfg);
    if (!r.ok) continue;
    const page = r.page;
    const memberIds = Array.isArray(page.memberIds) ? page.memberIds.slice() : [];
    // [localpatch:cognition-inertia] 分量按「一次整理」算，不按概括了多少条算——
    //   一次整理＝一条证据（同 liking 的 count/(count+k) 精神）。
    //   机器图式 weight 常到 4~10，整理稿封顶 2.5：它推动印象，但压不过机器从原文聚出的模式。
    const memberCount = memberIds.length;
    const rawWeight = cfg.reviewSchemaBase + Math.log2(1 + memberCount) * cfg.reviewSchemaStep;
    const weight = Math.round(Math.max(0.3, Math.min(cfg.reviewSchemaMax, rawWeight)) * 1000) / 1000;
    out.push({
      id: `rev_${page.id}`,
      centroid: page.title,
      memberIds,
      memberCount,
      weight,
      source: 'review',
      confidence: 0.6,
      period: page.period,
      reviewedAt: page.at || now,
    });
  }
  out.sort((a, b) => b.weight - a.weight);
  return out;
}

/**
 * [localpatch:review-pick] 会话整理的**候选清单**（2026-12-09 用户提：让她自己挑记不记）。
 *
 * 为什么要有：整理不是「把今天全写下来」，是先看一遍、再挑值得留的。
 * 没有清单，她要么全写（凑数）、要么不知道有什么可写。
 * 有了清单，她的动作就变成「从这几条里挑」——选择权在她，系统只负责摆出来。
 *
 * 清单只是候选：她挑中的通过 review_write 的 memberIds 回传，没挑的就**不记**
 * （原文仍在记忆卡里按 W/分层正常衰减，不会被删——「不记」不是「删除」）。
 *
 * @param {object} card 记忆卡
 * @param {object} [opts] { since, now, maxItems, maxChars, includeStages }
 * @returns {Array<{id, at, gist, weight, stage}>} 按 W 降序、其次时间倒序
 */
export function reviewCandidates(card, {
  since = 0, now = Date.now(), maxItems = 40, maxChars = 40, minChars = 0,
  includeStages = ['staging', 'long'],
} = {}) {
  const stages = new Set(Array.isArray(includeStages) ? includeStages : ['staging', 'long']);
  const from = Number(since) || 0;
  const floor = Math.max(0, Math.floor(Number(minChars) || 0));
  const out = [];
  for (const rec of card?.records || []) {
    if (!rec) continue;
    const at = Number(rec.lastSeenAt) || Date.parse(rec.createdAt ?? '') || 0;
    if (from > 0 && at && at < from) continue;
    const stage = stageOf(rec);
    if (!stages.has(stage)) continue;            // 归档/量子层不摆出来：那些已经不是「今天的事」
    const text = String(rec.gist ?? rec.text ?? '').trim();
    if (text.length < floor) continue;           // [localpatch:review-pick] 「好」「晚安」不是一件事
    if (!text) continue;
    out.push({
      id: rec.id ?? '',
      at,
      gist: text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text,
      weight: Math.round((Number(rec.weight) || 0) * 100) / 100,
      stage,
      // 信息量：真档案里同日记录的 W 挤在 1.1~1.6，光按 W 排，「好」「晚安」会排在
      // 「醒没醒。昨晚十二点多还在那儿贫…」前面。同 W 时给长一点的那条，
      // 因为她要挑的是「一件事」，不是「一句话」。
      chars: text.length,
    });
  }
  out.sort((a, b) => (b.weight - a.weight) || (b.chars - a.chars) || (b.at - a.at));
  return out.slice(0, Math.max(1, Math.floor(Number(maxItems) || 40)));
}

/**
 * [localpatch:review-pick] 把候选清单渲染成给她看的一段（带编号与日期，便于她挑）。
 * 返回 { text, items, chars }；空清单给一句「今天没什么要留的」，而不是空块。
 */
export function renderReviewCandidates(candidates = [], { maxItems = 12, now = Date.now() } = {}) {
  const list = (Array.isArray(candidates) ? candidates : []).slice(0, Math.max(1, Math.floor(Number(maxItems) || 12)));
  if (!list.length) return { text: '', items: [], chars: 0, empty: true };
  const lines = list.map((c, i) => {
    const d = c.at ? new Date(c.at) : null;
    const p = (n) => String(n).padStart(2, '0');
    const day = d && !Number.isNaN(d.getTime()) ? `${p(d.getMonth() + 1)}-${p(d.getDate())}` : '';
    return `${i + 1}. ${c.gist}${day ? `（${day}）` : ''}`;
  });
  const text = lines.join('\n');
  return { text, items: list, chars: text.length, empty: false };
}

/**
 * [localpatch:pre-sleep-moment] 候选清单**什么时候**摆（2026-12-10 改口径）。
 *
 * 2026-12-10 用户纠正：「睡前」指的是**每次休眠**（这一轮聊完了、要收尾/潜水/设置下一次唤醒），
 * 不是某个固定时段。所以原来那套 `candidateFromHour/candidateToHour`（20:00–05:00）是错的：
 * 她 15:00 聊完想睡，那一刻同样是睡前；而 21:00 正聊得起劲时，摆清单反而是打断。
 *
 * 判据只认一个事实：**此刻是不是睡前那一刻**。由宿主判断（它是唯一看得见会话状态的地方：
 * 观察窗已满足 / 对方已收尾 / 她刚收尾），core 只做纯决策，不猜时间。
 *
 * 为什么不该全天摆：候选不是任务提醒，是那一刻的原料。全天摆 = 每轮都在催她「写点东西」，
 * 她会为了交差而凑数，整理稿就退化成流水账（用户原话：可以整理，也可以不整理）。
 *
 * @param {{ preSleep?: boolean, config?: object }} [o]
 * @returns {{ open: boolean, reason: 'ok' | 'not-pre-sleep' | 'always' }}
 */
export function reviewCandidateMoment({ preSleep = false, config = {} } = {}) {
  const cfg = normalizeReviewConfig(config);
  if (cfg.candidateOnPreSleep === false) return { open: true, reason: 'always' }; // 手动常驻，排查用
  if (preSleep === true) return { open: true, reason: 'ok' };
  return { open: false, reason: 'not-pre-sleep' };
}

/**
 * 整理稿的保留策略：超上限时给出「可以再合并」的候选（不是直接删）。
 * 会话整理的天然下一步就是「把更早的几篇再压成一篇」，所以这里给的是合并建议。
 * @returns {{ keep: string[], mergeCandidates: string[], overflow: number }}
 */
export function planReviewRetention(pages = [], { config = {} } = {}) {
  const cfg = normalizeReviewConfig(config);
  const list = (Array.isArray(pages) ? pages : [])
    .filter((p) => p && p.id)
    .slice()
    .sort((a, b) => (Number(b?.at) || 0) - (Number(a?.at) || 0)); // 新→旧
  if (cfg.maxPages === null || list.length <= cfg.maxPages) {
    return { keep: list.map((p) => String(p.id)), mergeCandidates: [], overflow: 0 };
  }
  const overflow = list.length - cfg.maxPages;
  return {
    keep: list.slice(0, cfg.maxPages).map((p) => String(p.id)),
    // 最旧的若干篇：建议下次整理时合并成一篇（保留锚点可追溯）
    mergeCandidates: list.slice(cfg.maxPages).map((p) => String(p.id)),
    overflow,
  };
}
