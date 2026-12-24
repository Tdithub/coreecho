// [localpatch:recall-rerank] 唤醒时的「二次重排 + 多步导航」。
//
// 为什么要有它：叙事模式注入的是**预渲染**的记忆卡（memory-card-prompt-qq-groups.json），
// 里面「现在浮上来的」那节是 weight × (1 - mu·suppression) × (1 + kappa·valence) 排的，
// **完全不看眼前这句话**——所以经常浮上来一堆跟当前话题无关的旧事，而真正相关的没浮上来。
//
// 取长补短（借 AstrBot 记忆插件 rerank / navigate 的思路，按 CoreEcho 的场景精简）：
//   · 保留带 recency 的加权线性打分（不换 RRF）——local 分就是卡片那套 weight 公式；
//   · rerank = 本地分与「和这句话的词面相关度」各自 min-max 归一化后**等权凸组合**
//     （0.5 / 0.5；和插件一致：不相加，避免把语义相关性算两遍）；
//   · 只改顺序、不减少候选：池子取 topN×candidateMultiplier，截断在重排之后；
//   · navigate = 第一层不够（条数少 / 相关度弱）时，顺着已命中记录的标签和说话人再翻一层，
//     最多 maxSteps 步、每步 perStep 条；**不用模型、不调 embedding、零额外延迟**；
//   · 失败一律降级：算不出来就返回空，调用方按「没有额外召回」继续，不影响主卡注入。
//
// 刻意没做的：调 rerank 模型（插件用宿主 Provider，CoreEcho 没有；本地 llama.cpp 一次 ~5s 会拖垮唤醒）、
// 图谱遍历（插件用 LLM 抽实体建 node/edge，重资产；这里先用 tags + senderId 做轻量一层）。
import { lexicalScore } from './vector-memory.js?rev=20261224-v51-correction-note-retry';
import { currentMemoryRecords } from './correction-state.js?rev=20261224-v51-correction-note-retry';
import { normalizeRerankConfig, recordLine } from './memory-card.js?rev=20261224-v51-correction-note-retry';
import { DEFAULT_LIKING_CONFIG, normalizeLikingConfig, netOf, retrievalFactor } from './liking.js?rev=20261224-v51-correction-note-retry';
import {
  evokedFromRecall, reactivateValence, RHO_V, G_REXP, REACTIVATE_THETA,
} from './mood-valence.js?rev=20261224-v51-correction-note-retry';

const GENERIC_TAGS = new Set([
  'owner', 'private', 'group', 'pet', 'bili', 'qq', 'memory', 'manual', 'first',
  'anchor', 'pinned', 'shared', 'biliModule', 'qqModule',
]);

/** 本地分：和记忆卡「现在浮上来的」那节完全同一套公式（weight 已含 recency 加权）。
 * [localpatch:v19-alignment] §29：删掉静态线性偏置 kappa·eValence，换成情绪滤镜：
 *   P ∝ W · (1 − mu·supp) · (1 + moodGain·V_cur·eValence)
 * 无 mood（V_cur）时滤镜恒为 1。
 * [localpatch:liking-recall] §16 v6 通路①补到「翻旧事」这条链：记忆卡的分层检索早就按好感
 * 偏置（memory-card.js 的 scoreBaseOf），但「顺着这句话翻旧事」走的是这个函数——两条链
 * 打分口径不一致，同一批记录在卡片里和重排里排序会互相打架。
 * 只乘 `e^(kappaLike·net)`（和 memory-card 同一个 retrievalFactor、同一个 kappaLike），
 * 不改 W、不写盘；likeIndex 为 null 时恒为 1，与接入前逐字节等价。 */
export function localScoreOf(record, { mu = 0.4, moodGain = 0.3, mood = null, likeIndex = null, likeCfg = null } = {}) {
  const weight = Number(record?.weight) || 0;
  const suppression = Math.min(1, Math.max(0, Number(record?.suppression) || 0));
  const valence = Math.min(1, Math.max(-1, Number(record?.eValence) || 0));
  let moodVal = null;
  if (mood && typeof mood === 'object') {
    const raw = Number.isFinite(Number(mood.V))
      ? Number(mood.V) : (Number(mood.Vcp) || 0) - (Number(mood.Vcn) || 0);
    if (Number.isFinite(raw) && moodGain > 0) moodVal = Math.min(1, Math.max(-1, raw));
  }
  const moodFilter = moodVal === null ? 1 : Math.max(0, 1 + moodGain * moodVal * valence);
  const likeFilter = likeIndex
    ? retrievalFactor(netOf(likeIndex, record), (likeCfg && Number(likeCfg.kappaLike)) || DEFAULT_LIKING_CONFIG.kappaLike)
    : 1;
  return Math.max(0, weight * (1 - mu * suppression) * moodFilter * likeFilter);
}

function relevanceOf(query, record) {
  const hay = [record?.title, record?.text, Array.isArray(record?.tags) ? record.tags.join(' ') : '']
    .filter(Boolean).join(' ');
  return lexicalScore(query, hay);
}

function minMaxNorm(value, values) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return 0;
  if (max <= min) return max > 0 ? 1 : 0;
  return (value - min) / (max - min);
}

function eligible(record) {
  return record
    && record.clarity !== 'forgotten'
    && record.quarantined !== true
    && Number(record.weight) > 0
    && (record.text || record.title);
}

/**
 * [localpatch:emotion-reactivation] 设计稿 v24 回想闭环第④步「情绪再激活」：
 * 把「当下心境 V_cur」朝「刚想起来的那些事」拽一把（ρ 保留 + γ 注入）。
 *
 * 为什么放在重排层：这里才知道「这一轮到底想起了什么」。相关度 < reactivate.theta
 * （= 设计稿 RECHARGE_THETA 0.4）的命中不算「真的想起来」，但若命中**全**低于门槛，
 * 设计稿的口径是退回全部 picks（`src = relevant or picked`）——照抄，不做改良。
 *
 * 只报数、不写盘：V_cur 的持久化归宿主（桥接/插件/桌面宿主各自决定）。
 * @returns {null|{applied:boolean,before:object,after:object,delta:object,count:number,source:string}}
 */
export function affectFromRecall(mood, picks, cfg = {}) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  if (c.enabled === false || !mood) return null;
  const evoked = evokedFromRecall(picks, { theta: c.theta ?? REACTIVATE_THETA });
  if (!evoked.count) return null;
  const out = reactivateValence(mood, evoked, { rho: c.rho ?? RHO_V, gamma: c.gamma ?? G_REXP });
  return { ...out, relevantCount: evoked.relevantCount, source: evoked.source };
}

/**
 * 一层重排：候选池 → 双通道归一化等权组合 → 按相关度门槛过滤 → 取 topN。
 * 纯函数，无 IO。
 */
export function rerankRecall({ query = '', records = [], config = {}, mood = null, now = Date.now(), likeIndex = null, likeCfg = null } = {}) {
  const cfg = normalizeRerankConfig(config);
  const q = String(query ?? '').trim();
  // [localpatch:v19-alignment] 情绪滤镜用的当前心境（V_cur）；cfg 里带 moodGain/mu 时并入。
  const scoreCfg = { mu: cfg.mu ?? 0.4, moodGain: cfg.moodGain ?? 0.3, mood, likeIndex, likeCfg };
  if (!cfg.enabled) return { picks: [], steps: 0, candidates: 0, reason: 'disabled' };
  if (!q) return { picks: [], steps: 0, candidates: 0, reason: 'no_query' };
  // 单字消息（「好」「嗯」「草」）词面能命中一大堆记录，全是噪声——不值得翻。
  if (q.replace(/\s+/g, '').length < 2) return { picks: [], steps: 0, candidates: 0, reason: 'too_short' };
  const pool = currentMemoryRecords(records).filter(eligible);
  if (!pool.length) return { picks: [], steps: 0, candidates: 0, reason: 'empty_pool' };
  const limit = Math.max(cfg.topN, Math.min(cfg.candidateLimit, cfg.topN * cfg.candidateMultiplier));
  const scored = pool.map((rec) => ({ rec, local: localScoreOf(rec, scoreCfg), rel: relevanceOf(q, rec) }));
  const locals = scored.map((s) => s.local);
  const rels = scored.map((s) => s.rel);
  for (const s of scored) {
    // 等权凸组合：本地分（重要 + 情绪 + recency）与词面相关度各占一半。
    s.combined = 0.5 * minMaxNorm(s.local, locals) + 0.5 * minMaxNorm(s.rel, rels);
  }
  const relevant = scored
    .filter((s) => s.rel >= cfg.minRelevance)
    .sort((a, b) => (b.combined - a.combined) || (b.local - a.local) || 0)
    .slice(0, limit);
  const picks = relevant.slice(0, cfg.topN).map((s) => ({ rec: s.rec, rel: s.rel, local: s.local, combined: s.combined, via: 'direct' }));
  return {
    picks,
    steps: 1,
    candidates: pool.length,
    limit,
    reason: picks.length ? 'ok' : 'below_threshold',
    // [localpatch:emotion-reactivation] 想起之后心境被拽到哪儿（没 mood 时为 null）。
    affect: affectFromRecall(mood, picks, cfg.reactivate),
  };
}

/**
 * 多步导航：第一层不够时，顺着已命中记录的标签 / 说话人再翻一层。
 * 只做一层扩展（maxSteps>=2 时），不加模型、不加 IO。
 */
export function navigateRecall({ query = '', records = [], config = {}, mood = null, now = Date.now(), likeIndex = null, likeCfg = null } = {}) {
  const cfg = normalizeRerankConfig(config);
  // [localpatch:v19-alignment] 第二层扩展复用同一套情绪滤镜。
  const scoreCfg = { mu: cfg.mu ?? 0.4, moodGain: cfg.moodGain ?? 0.3, mood, likeIndex, likeCfg };
  const first = rerankRecall({ query, records, config: { ...cfg, topN: Math.max(cfg.topN, cfg.perStep) }, mood, now, likeIndex, likeCfg });
  if (!first.picks.length) return { ...first, steps: first.steps, expanded: 0 };
  const picks = [...first.picks];
  let expanded = 0;
  const needMore = picks.length < cfg.topN || (first.picks[0] && first.picks[0].rel < cfg.strongRelevance);
  if (cfg.maxSteps >= 2 && needMore) {
    const tagVotes = new Map();
    const people = new Set();
    for (const pick of picks) {
      for (const tag of (pick.rec.tags ?? [])) {
        const key = String(tag);
        if (!key || GENERIC_TAGS.has(key)) continue;
        tagVotes.set(key, (tagVotes.get(key) ?? 0) + 1);
      }
      if (pick.rec.senderId) people.add(String(pick.rec.senderId));
    }
    if (tagVotes.size || people.size) {
      const seen = new Set(picks.map((p) => p.rec.id));
      const extra = [];
      for (const rec of currentMemoryRecords(records)) {
        if (!eligible(rec) || seen.has(rec.id)) continue;
        let bonus = 0;
        for (const tag of (rec.tags ?? [])) if (tagVotes.has(String(tag))) bonus += tagVotes.get(String(tag));
        if (rec.senderId && people.has(String(rec.senderId))) bonus += 1;
        if (!bonus) continue;
        // 只被一条记录顺出来的标签太弱（「daily」这种谁都有），要求至少两条共鸣才值得翻。
        if (bonus < 2) continue;
        extra.push({ rec, bonus, rel: relevanceOf(query, rec), local: localScoreOf(rec, scoreCfg) });
      }
      extra.sort((a, b) => (b.bonus - a.bonus) || (b.rel - a.rel) || (b.local - a.local));
      for (const item of extra.slice(0, cfg.perStep)) {
        picks.push({ rec: item.rec, rel: item.rel, local: item.local, combined: 0, via: 'linked', bonus: item.bonus });
        expanded += 1;
      }
    }
  }
  // 最终只留 topN：direct 优先，linked 补位（保证「顺着线索想起来」的也能露脸）。
  const direct = picks.filter((p) => p.via === 'direct');
  const linked = picks.filter((p) => p.via === 'linked');
  const finalPicks = [...direct.slice(0, cfg.topN)];
  for (const p of linked) {
    if (finalPicks.length >= cfg.topN) break;
    finalPicks.push(p);
  }
  // [localpatch:liking-recall] 灰度观测：这一轮好感偏置到底动了哪几条。
  // 只在 likeIndex 存在时统计，enabled=false 时整块为 null（返回结构与接入前一致）。
  const liking = likeIndex
    ? {
      enabled: true,
      targets: likeIndex.size,
      // 被偏置（net≠0）的 picks 数与净好感区间——「改了多少」的可审计口径。
      biased: finalPicks.filter((p) => netOf(likeIndex, p.rec) !== 0).length,
      netMin: finalPicks.reduce((m, p) => Math.min(m, netOf(likeIndex, p.rec)), 0),
      netMax: finalPicks.reduce((m, p) => Math.max(m, netOf(likeIndex, p.rec)), 0),
    }
    : null;
  return {
    picks: finalPicks,
    steps: expanded ? 2 : 1,
    candidates: first.candidates,
    expanded,
    reason: first.reason,
    liking,
    // [localpatch:emotion-reactivation] 第二层「顺着线索想起来」的也算进了唤起；
    // 这里按最终的 finalPicks 重算，别拿第一层的 affect 糊过去。
    affect: affectFromRecall(mood, finalPicks, cfg.reactivate),
  };
}

/** 渲染成注入块。voice 和记忆卡共用同一套口吻，别一个口语一个日志体。
 *  avoidText：预渲染卡里已经有的那几行就别再贴一遍（同一句记忆注入两次纯属浪费 token）。 */
export function renderRecallBlock(picks, {
  voice = null, ownerLabel = '主人', platform = 'qq', now = Date.now(), maxChars = 700, avoidText = '',
} = {}) {
  if (!Array.isArray(picks) || !picks.length) return '';
  const seen = String(avoidText ?? '');
  const lines = [];
  for (const pick of picks) {
    const line = recordLine(pick.rec, { platform, full: false, ownerLabel, voice, now });
    if (seen && seen.includes(line)) continue;
    lines.push(line);
  }
  if (!lines.length) return '';
  let block = [
    '## 这会儿想起来的（顺着这句话）',
    '（是顺着眼前这句话翻出来的旧事，不是全部记忆；对不上就直接说记错了。）',
    ...lines,
  ].join('\n');
  if (Number(maxChars) > 0 && block.length > maxChars) block = `${block.slice(0, Math.max(0, maxChars - 1))}…`;
  return block;
}
