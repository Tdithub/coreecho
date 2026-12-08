// [localpatch:associative-network]
// 联想网络 A_ij（设计文档 emotion_memory_system v4 §5）：纯函数、零 IO、零依赖。
//   · 建边：新记忆与既有记忆按相似度 >= thetaSim 建边，边权累加 A_ij = min(aMax, A_ij + alphaEdge·sim)；
//     相似度可外部注入（similarityOf(a,b) 回调，优先），缺省回退字符二字 bigram Dice。
//   · 共检索强化（Hebbian）：被一起检索到的记忆，边权 += reinforce（reinforceAssoc，已导出）。
//   · 边衰减与修剪：乘性 A_ij ← A_ij·(1 − decayEdge)，低于 pruneBelow 断边（decayAssoc）。
//   · 传播激活检索：从「浮上来的」种子沿边扩散 hops 跳，每跳乘 decayAct（spreadActivation）。
// 说明：本文档的「cos(cue, vec)」在 memory-card 里没有向量（向量走 vector-memory.js 另一套），
// 这里用确定性「字符二字 bigram Dice」做文本相似度，与 recallFullMemory / recall-rerank 的
// 「中文二字词」口径一致，不依赖 embedding 服务、零网络、零延迟。

export const ASSOC_VERSION = 1;

export const DEFAULT_ASSOC_CONFIG = Object.freeze({
  enabled: false,      // 总开关：默认关（可见行为变化交给配置，与 curve/quarantine/memoryRoute 同款）
  thetaSim: 0.5,       // §5 THETA_SIM：建边相似度门槛
  alphaEdge: 0.5,      // §5 ALPHA_EDGE：边权系数
  aMax: 5.0,           // §5 A_MAX：边权上限
  decayEdge: 0.01,     // §5 DECAY_EDGE=λ_edge：每日乘性衰减速率（A_ij ← A_ij·(1−λ)，非减法）
  reinforce: 0.1,      // §5 REINFORCE：共检索强化加幅
  hops: 2,             // §5 HOPS：传播跳数
  decayAct: 0.5,       // §5 DECAY_ACT：每跳激活衰减
  pruneBelow: 0.01,    // §5 边衰减与修剪：低于此值断边
  maxEdgesPerRecord: 8, // 每条记录最多建几条边（防 O(n²) 图无限膨胀）
  spreadTopN: 4,        // 传播激活后最多带出几条「联想到的」邻居
});

export function normalizeAssocConfig(input) {
  const d = DEFAULT_ASSOC_CONFIG;
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const num = (v, fb, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fb);
  return {
    enabled: raw.enabled === true,
    thetaSim: num(raw.thetaSim, d.thetaSim, 0, 1),
    alphaEdge: num(raw.alphaEdge, d.alphaEdge, 0, 10),
    aMax: num(raw.aMax, d.aMax, 0, 100),
    decayEdge: num(raw.decayEdge, d.decayEdge, 0, 1),
    reinforce: num(raw.reinforce, d.reinforce, 0, 10),
    hops: Math.round(num(raw.hops, d.hops, 0, 6)),
    decayAct: num(raw.decayAct, d.decayAct, 0, 1),
    pruneBelow: num(raw.pruneBelow, d.pruneBelow, 0, 1),
    maxEdgesPerRecord: Math.round(num(raw.maxEdgesPerRecord, d.maxEdgesPerRecord, 1, 50)),
    spreadTopN: Math.round(num(raw.spreadTopN, d.spreadTopN, 0, 20)),
  };
}

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);

/** 字符二字 bigram 集合（去空白、小写）。中文「你好吗」→ {你好, 好吗}。
 *  [localpatch:schema-on2] 2026-12-08 导出：schema.js 的倒排索引要用同一份切分语义，
 *  不导出就得复制一份，切分一旦漂移相似度就悄悄不一致。 */
export function bigrams(s) {
  const t = String(s ?? '').toLowerCase().replace(/\s+/g, '');
  const set = new Set();
  for (let i = 0; i + 1 < t.length; i += 1) set.add(t.slice(i, i + 2));
  return set;
}

/** 文本相似度：Dice 系数 ∈ [0,1]。空串 0。 */
export function textSimilarity(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const g of A) if (B.has(g)) inter += 1;
  return (2 * inter) / (A.size + B.size);
}

/** 边权：A_ij = min(aMax, alphaEdge * sim)。 */
export function edgeWeight(sim, cfg = DEFAULT_ASSOC_CONFIG) {
  return Math.round(Math.min(cfg.aMax, cfg.alphaEdge * clamp01(sim)) * 10000) / 10000;
}

/** 收敛一条 assoc 列表（去非法项、去重、钳制）。供 normalizeRecord 白名单与纯函数复用。 */
export function normalizeAssocList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const e of list) {
    const id = String(e?.id ?? '').trim();
    const w = Number(e?.w);
    if (!id || !Number.isFinite(w) || w <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, w: Math.round(w * 10000) / 10000 });
  }
  return out;
}

/**
 * 建边候选：新记录与既有记录按相似度 >= thetaSim 者入选，按 sim 降序，最多 maxEdgesPerRecord 条。
 *   · similarityOf(a, b)：可选外部相似度回调（如向量 cosine），返回 [0,1]；
 *     命中且为有限数时优先用它，否则回退字符二字 bigram Dice（保持向后兼容）。
 */
export function linkCandidates(newRecord, existingRecords, cfg = DEFAULT_ASSOC_CONFIG, similarityOf) {
  const newBody = `${newRecord?.title ?? ''} ${newRecord?.text ?? ''}`;
  const newId = String(newRecord?.id ?? '');
  const simOf = typeof similarityOf === 'function' ? similarityOf : null;
  const cands = [];
  for (const rec of existingRecords) {
    if (String(rec?.id ?? '') === newId) continue;
    if (rec?.clarity === 'forgotten') continue;
    let sim;
    if (simOf) {
      const raw = Number(simOf(newRecord, rec));
      sim = Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : textSimilarity(newBody, `${rec?.title ?? ''} ${rec?.text ?? ''}`);
    } else {
      sim = textSimilarity(newBody, `${rec?.title ?? ''} ${rec?.text ?? ''}`);
    }
    if (sim >= cfg.thetaSim) cands.push({ id: String(rec.id), sim });
  }
  cands.sort((a, b) => b.sim - a.sim);
  return cands.slice(0, cfg.maxEdgesPerRecord);
}

/**
 * 为一条新记录建好它的 assoc 列表（边存「新记录 → 既有记录」单向，检索时补反向）。
 *   · 边权累加（v19 §5.1）：A_ij = min(aMax, A_ij + alphaEdge·sim)。
 *     若 newRecord 已存在到同一邻居的旧边，则在旧权上累加而非覆盖；封顶 aMax。
 *   · similarityOf：可选外部相似度回调，见 linkCandidates。
 */
export function buildAssoc(newRecord, existingRecords, cfg = DEFAULT_ASSOC_CONFIG, similarityOf) {
  const cands = linkCandidates(newRecord, existingRecords, cfg, similarityOf);
  const out = new Map();
  // 先保留记录上已有的边（本次候选没命中也不丢；衰减/修剪交给 decayAssoc）
  for (const e of normalizeAssocList(newRecord?.assoc)) out.set(e.id, Number(e.w));
  // 候选边累加到既有权上：A_ij = min(aMax, A_ij + alphaEdge·sim)
  for (const c of cands) {
    const prev = out.get(c.id) ?? 0;
    const w = Math.round(Math.min(cfg.aMax, prev + edgeWeight(c.sim, cfg)) * 10000) / 10000;
    out.set(c.id, w);
  }
  const merged = Array.from(out, ([id, w]) => ({ id, w }));
  if (merged.length > cfg.maxEdgesPerRecord) {
    merged.sort((a, b) => b.w - a.w);
    merged.length = cfg.maxEdgesPerRecord; // 守住「每条记录最多建几条边」
  }
  return merged;
}

/** 共检索强化（Hebbian，纯函数）：对 coRetrievedIds 里的边 w += reinforce（封顶 aMax），返回新 assoc 列表。 */
export function reinforceAssoc(record, coRetrievedIds, cfg = DEFAULT_ASSOC_CONFIG) {
  const ids = new Set((Array.isArray(coRetrievedIds) ? coRetrievedIds : []).map(String));
  const out = [];
  for (const e of normalizeAssocList(record?.assoc)) {
    const w = ids.has(String(e.id))
      ? Math.round(Math.min(cfg.aMax, Number(e.w) + cfg.reinforce) * 10000) / 10000
      : Number(e.w);
    out.push({ id: e.id, w });
  }
  return out;
}

/**
 * 边衰减与修剪（纯函数，v19 §5.3 乘性）：A_ij ← A_ij·(1 − λ_edge)，
 * 其中 λ_edge = cfg.decayEdge（默认 0.01，语义为乘性速率，不再是每日减法量）；
 * 修剪：w < pruneBelow 断边（保留 w >= pruneBelow）。返回新 assoc 列表。
 */
export function decayAssoc(record, cfg = DEFAULT_ASSOC_CONFIG) {
  const rate = clamp01(Number.isFinite(Number(cfg?.decayEdge)) ? Number(cfg.decayEdge) : DEFAULT_ASSOC_CONFIG.decayEdge);
  const pruneBelow = Number.isFinite(Number(cfg?.pruneBelow)) ? Number(cfg.pruneBelow) : DEFAULT_ASSOC_CONFIG.pruneBelow;
  const out = [];
  for (const e of normalizeAssocList(record?.assoc)) {
    const w = Math.round((Number(e.w) * (1 - rate)) * 10000) / 10000;
    if (w >= pruneBelow) out.push({ id: e.id, w });
  }
  return out;
}

/**
 * 传播激活检索（§5）：从种子节点沿联想边扩散 hops 跳，每跳 delta_j += a_ij * act_i * decayAct。
 *   · seeds: [{ id, act }]，act = 种子激活量（自由回忆时 = 记忆权重 W）。
 *   · records: 含 .id 与 .assoc（单向边）；这里把反向边补上，图按无向处理。
 *   · 返回 Map<id, delta>：只含非种子节点，值为累计传播激活。
 */
export function spreadActivation(seeds, records, cfg = DEFAULT_ASSOC_CONFIG) {
  const hops = Math.max(0, Math.min(6, Math.round(Number(cfg.hops) || 0)));
  const decay = clamp01(cfg.decayAct);
  const adj = new Map(); // id -> [{id, w}] 无向邻接（补反向）
  for (const rec of records) {
    const rid = String(rec?.id ?? '');
    if (!rid) continue;
    const list = adj.get(rid) ?? [];
    for (const e of normalizeAssocList(rec?.assoc)) {
      list.push({ id: e.id, w: e.w });
      const rev = adj.get(e.id) ?? [];
      rev.push({ id: rid, w: e.w });
      adj.set(e.id, rev);
    }
    adj.set(rid, list);
  }
  const seedSet = new Set((Array.isArray(seeds) ? seeds : []).map((s) => String(s?.id ?? '')));
  const delta = new Map();
  let frontier = new Map();
  for (const s of (Array.isArray(seeds) ? seeds : [])) {
    const act = Math.max(0, Number(s?.act) || 0);
    if (act <= 0) continue;
    frontier.set(String(s.id), act);
  }
  for (let hop = 1; hop <= hops; hop += 1) {
    const next = new Map();
    for (const [id, act] of frontier) {
      for (const nb of (adj.get(id) ?? [])) {
        if (seedSet.has(nb.id)) continue; // 不回灌种子
        const d = act * nb.w * decay;
        if (d <= 0) continue;
        next.set(nb.id, (next.get(nb.id) ?? 0) + d);
        delta.set(nb.id, (delta.get(nb.id) ?? 0) + d);
      }
    }
    frontier = next;
  }
  return delta;
}
