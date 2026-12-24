// [localpatch:schema-layer]
// 图式层（设计文档 emotion_memory_system v4 §7）：纯函数、零 IO、零网络。
//   · 聚类：≥ schemaNMin 条「高相似」(sim ≥ schemaSim) 的情节聚成一个图式节点。
//   · 质心：纯文本体系没有向量（向量走 vector-memory.js 另一套），用「成员里 weight 最高那条」
//     的标题（缺标题用正文）作代表 centroid。
//   · 权重（v19 B9）：W = min(W_MAX, (成员 weight 均值 + schemaBonus) × 成员数)，且不低于 W_floor。
//     成员数参与 = 「反复确认越多次越可信」；旧版只算 mean+bonus、漏乘成员数，图式权重被系统性低估。
//   · 更慢衰减：图式是派生聚合——成员在遗忘曲线（clarity 五档）上慢慢淡，均值下降慢、且
//     bonus 垫底；只有成员数跌破 schemaNMin（成员被淘汰到 forgotten）图式才会消失。
//     这等价于 §7「衰减 = 情节 × SCHEMA_DECAY_FACTOR」的语义（图式比情节存活更久）。
//   · 知识来源：图式一旦形成，knowledgeSource = schema（0.8），对齐 P1 元认知预留的 schema 来源。
import { textSimilarity, bigrams } from './associative-network.js?rev=20261224-v51-correction-note-retry';

export const SCHEMA_VERSION = 2; // v2：新增 filterSchemasByVisible（注入块按场地过滤图式）

/** v19 §6/§17 常量：存储权重上界 W_MAX=10.0；永久残底 W_FLOOR=0.2。
 *  W_FLOOR 作为图式条目权重的地板：图式一旦形成就不低于此值，永不因衰减掉进淡化池/被删除。
 *  TODO(lead)：把 W_FLOOR 接到遗忘系统（淡化池/删除判定）——本模块只对图式条目自身做地板钳制，
 *  真正的「永久记忆不删除」判定在遗忘侧，需要 lead 在 config 与状态机里接线。 */
export const W_FLOOR = 0.2;
export const W_MAX = 10;
/** 明确归属的别名（供 lead/测试按语义引用）。 */
export const SCHEMA_W_FLOOR = W_FLOOR;
export const SCHEMA_W_MAX = W_MAX;

export const DEFAULT_SCHEMA_CONFIG = Object.freeze({
  enabled: false,          // 总开关：默认关（可见行为变化交给配置，与 curve/quarantine/memoryRoute 同款）
  schemaSim: 0.8,          // §7 SCHEMA_SIM：聚成图式的相似度门槛（⚠ 运行时 config 现值 0.55，需 lead 统一改）
  schemaNMin: 3,           // §7 SCHEMA_N_MIN：至少几条相似情节才成图式（与 normalizeSchemaList 统一为 3）
  schemaDecayFactor: 0.3,  // §7 SCHEMA_DECAY_FACTOR：图式更慢衰减（本版用聚合语义体现，见头注）
  schemaBonus: 0.5,        // §7 SCHEMA_BONUS：图式权重加成（均值之外）
  schemaTopN: 3,           // 注入时最多带几条图式
  centroidMaxChars: 60,    // 质心文本截断长度
  source: 'card',          // [localpatch:schema-perf] 图式来源：'card'=复用 card.schemas（维护期聚类过的，快）；'live'=每轮 buildSchemas 重聚类（逃生口，诊断/对比用）
});

export function normalizeSchemaConfig(input) {
  const d = DEFAULT_SCHEMA_CONFIG;
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const num = (v, fb, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fb);
  return {
    enabled: raw.enabled === true,
    schemaSim: num(raw.schemaSim, d.schemaSim, 0, 1),
    schemaNMin: Math.round(num(raw.schemaNMin, d.schemaNMin, 3, 100)), // 下限 3：与 buildSchemas/normalizeSchemaList 统一
    schemaDecayFactor: num(raw.schemaDecayFactor, d.schemaDecayFactor, 0, 1),
    schemaBonus: num(raw.schemaBonus, d.schemaBonus, 0, 10),
    schemaTopN: Math.round(num(raw.schemaTopN, d.schemaTopN, 1, 20)),
    centroidMaxChars: Math.round(num(raw.centroidMaxChars, d.centroidMaxChars, 10, 200)),
    source: raw.source === 'live' ? 'live' : 'card', // 逃生口只认显式 'live'，其余一律 'card'
  };
}

/** 收敛一张图式列表（去非法/去重/钳制）。供 normalizeCard 白名单与纯函数复用。
 *  v19 B9：成员门槛与 buildSchemas 统一为 schemaNMin（默认 3）；weight 不低于 W_FLOOR。
 *  [localpatch:review-schema] 例外：`source: 'review'`（她的整理稿）门槛是 **1 条**。
 *  理由：图式的 3 条门槛是「至少 3 条高相似情节才够叫反复」，而整理稿不是聚类结果——它是她
 *  自己写下的一篇叙述，引用 1 条记忆也成立。曾经的写法让 1~2 条的整理稿被这里静默丢掉
 *  （实测：2 成员的 rev_ 条目归一化后直接消失，注入里一条都不出现），是 §3 接线的真洞。
 *  整理稿的 source / confidence 要原样保留，不能被洗成 'schema'/0.8——否则「哪条是我写的」就分不出来了。 */
export function normalizeSchemaList(list, cfg = DEFAULT_SCHEMA_CONFIG) {
  if (!Array.isArray(list)) return [];
  const nMin = Math.max(3, Math.round(Number(cfg?.schemaNMin) || DEFAULT_SCHEMA_CONFIG.schemaNMin));
  const seen = new Set();
  const out = [];
  for (const s of list) {
    const id = String(s?.id ?? '').trim();
    const centroid = String(s?.centroid ?? '').trim();
    const memberIds = Array.isArray(s?.memberIds) ? s.memberIds.map(String).filter(Boolean) : [];
    const memberCount = Number(s?.memberCount);
    let weight = Number(s?.weight);
    const isReview = s?.source === 'review';
    const need = isReview ? 1 : nMin;
    if (!id || !centroid || memberIds.length < need) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    weight = Number.isFinite(weight) && weight > 0 ? Math.max(W_FLOOR, weight) : W_FLOOR;
    const confidence = Number(s?.confidence);
    out.push({
      id,
      centroid,
      memberIds: memberIds.slice(0, 50),
      memberCount: Number.isFinite(memberCount) && memberCount >= need ? Math.round(memberCount) : memberIds.length,
      weight: Math.round(Math.min(W_MAX, weight) * 1000) / 1000,
      source: isReview ? 'review' : 'schema',
      confidence: isReview
        ? (Number.isFinite(confidence) && confidence > 0 ? Math.min(1, confidence) : 0.6)
        : 0.8,
      createdAt: typeof s?.createdAt === 'string' && s.createdAt ? s.createdAt : '',
      updatedAt: typeof s?.updatedAt === 'string' && s.updatedAt ? s.updatedAt : '',
      ...(isReview && typeof s?.period === 'string' && s.period ? { period: s.period } : {}),
    });
  }
  return out;
}

/** FNV-1a 32 位，确定性、零依赖。 */
function stableHash(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * [localpatch:schema-lowinfo] 低信息判据（与入卡闸 low-info-gate 同一口径）：
 * 正文短于 8 个有效字（去空白/标点/markdown 符号后）且情绪弱。
 * 用于下游过滤（聚类、锚点、检索展示）——存量垃圾拦在消费端，不占也不污染。
 */
export function isLowInfoRecord(record, { minChars = 8 } = {}) {
  const rec = record && typeof record === 'object' ? record : {};
  const raw = String(rec.text ?? rec.gist ?? '');
  // 有效字：去空白、markdown 符号、纯标点与分隔符（— · * # > ` 空格等）
  const effective = raw.replace(/[\s\p{P}\p{N}₊*#>`~—·\-]+/gu, '');  // 数字也排除：纯日期时间戳行没有语义
  if (effective.length === 0) return true;                    // 纯符号/分隔符行
  if (effective.length >= minChars) return false;
  // 短但情绪强 → 不算低信息（「想你」两个字也值得记）
  const strongEmotion = Math.max(Number(rec.eValencePos) || 0, Number(rec.eValenceNeg) || 0) >= 0.3
    || Number(rec.eIntensity ?? 0.5) >= 0.6;
  return !strongEmotion;
}

/**
 * 聚类（贪心单遍）：把「高相似」记录聚成图式节点。返回按 weight 降序的图式列表。
 *
 * [localpatch:schema-on2] 2026-12-08 倒排索引版：旧实现每条记录 × 每个簇心算一次
 * textSimilarity（O(n²) 次 bigram Dice），817 条 1.3s、5000 条二次方放大——记忆只增不减，
 * 这是定时炸弹。拆法：每个簇心维护 bigram 集 + 全局倒排 bigram→簇下标；新记录的
 * bigram 集在倒排里只命中「确有共享」的簇，共享计数就是 |A∩B|，Dice 可直接算出，
 * 与 textSimilarity 逐位一致（同一份 bigrams 切分 + 同一 Dice 公式）。无交集的簇 sim=0，
 * 永远不可能是 best（bestSim 初始 0 且 schemaSim>0），贪心结果与旧版完全一致。
 * 复杂度：近似 Σ(每 bigram 的倒排命中数)，真实语料下每 bigram 只出现在少数簇心。
 */
export function buildSchemas(records, cfg = DEFAULT_SCHEMA_CONFIG) {
  // [localpatch:schema-lowinfo] 2026-12-11 低信息记录不参与聚类：
  //   实机注入出现【一直以来的印象】和土豆：嗯嗯、和土豆：好——
  //   去重窗口只有 2 天，「嗯嗯」隔两天又是新记录，3 条就聚成"反复经历的印象"。
  //   入卡闸（minInfoChars）只拦新增；这条拦存量对下游的污染。
  const list = (Array.isArray(records) ? records : [])
    .filter((r) => r && r.clarity !== 'forgotten' && Number(r.weight) > 0)
    .filter((r) => !isLowInfoRecord(r));
  const sorted = [...list].sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
  const clusters = []; // { centroidBody, centroid, members, grams: Set }
  const inverted = new Map(); // bigram -> 簇下标列表
  for (const rec of sorted) {
    const body = `${rec.title ?? ''} ${rec.text ?? ''}`;
    const grams = bigrams(body);
    // 倒排查共享：cand.get(ci) = |grams(rec) ∩ grams(cluster)|（记录侧 set 语义，每 bigram 计一次）。
    const cand = new Map();
    for (const g of grams) {
      const hits = inverted.get(g);
      if (!hits) continue;
      for (const ci of hits) cand.set(ci, (cand.get(ci) || 0) + 1);
    }
    let best = null;
    let bestSim = 0;
    for (const [ci, inter] of cand) {
      const cl = clusters[ci];
      // 上界剪枝：inter ≤ min(|A|,|B|)，Dice 上界 2·min/(|A|+|B|) 不到 schemaSim 的不用比。
      const upper = (2 * Math.min(grams.size, cl.grams.size)) / (grams.size + cl.grams.size);
      if (upper < cfg.schemaSim) continue;
      const sim = (2 * inter) / (grams.size + cl.grams.size);
      if (sim > bestSim) { bestSim = sim; best = cl; }
    }
    if (best && bestSim >= cfg.schemaSim) {
      best.members.push(rec);
    } else {
      const idx = clusters.length;
      clusters.push({
        centroidBody: body,
        centroid: String(rec.title || rec.text || '').slice(0, cfg.centroidMaxChars),
        members: [rec],
        grams,
      });
      for (const g of grams) {
        const hits = inverted.get(g);
        if (hits) hits.push(idx);
        else inverted.set(g, [idx]);
      }
    }
  }
  const schemas = [];
  for (const cl of clusters) {
    if (cl.members.length < cfg.schemaNMin) continue;
    const ids = cl.members.map((m) => String(m.id)).sort();
    const mean = cl.members.reduce((s, m) => s + (Number(m.weight) || 0), 0) / cl.members.length;
    schemas.push({
      id: `sch_${stableHash(ids.join('|'))}`,
      centroid: cl.centroid,
      memberIds: ids,
      memberCount: cl.members.length,
      // v19 B9：成员数参与——W = clamp(W_floor, min(W_MAX, (mean + bonus) × 成员数))
      weight: Math.round(Math.max(W_FLOOR, Math.min(W_MAX, (mean + cfg.schemaBonus) * cl.members.length)) * 1000) / 1000,
      source: 'schema',
      confidence: 0.8,
    });
  }
  schemas.sort((a, b) => b.weight - a.weight);
  return schemas;
}

/** 维护：重建图式（派生自当前记录），保留跨维护的 createdAt 连续性，写回 card.schemas。 */
/**
 * [localpatch:review-as-schema] 合并机器图式与她的整理（2026-12-09）。
 * 判据：两组都保留（机器=从原文聚出的模式，review=她想明白的结论），
 * 按 weight 降序合并、按 id 去重、受 maxTotal 截断。
 * 为什么不去重「同主题」：主题相近但立场可能不同——原文说「她讨厌被管」，
 * 她的整理说「我其实只是怕孤单」，两者的价值恰恰在于并存。
 * @param {Array} schemas 机器图式（buildSchemas）
 * @param {Array} reviewSchemas reviewPagesToSchemas
 * @returns {Array} 合并后的列表（新数组，不改入参）
 */
export function mergeReviewSchemas(schemas = [], reviewSchemas = [], { maxTotal = 8 } = {}) {
  const seen = new Set();
  const merged = [];
  for (const item of [...(Array.isArray(schemas) ? schemas : []), ...(Array.isArray(reviewSchemas) ? reviewSchemas : [])]) {
    if (!item || !item.id) continue;
    const id = String(item.id);
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push({ ...item });
  }
  merged.sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
  return Number.isFinite(Number(maxTotal)) && maxTotal > 0 ? merged.slice(0, maxTotal) : merged;
}

export function refreshSchemas(card, schemaCfg = DEFAULT_SCHEMA_CONFIG, now = Date.now()) {
  if (schemaCfg.enabled !== true) return { changed: 0, schemas: 0 };
  const next = buildSchemas(card?.records ?? [], schemaCfg);
  const prev = new Map((card?.schemas ?? []).map((s) => [String(s?.id ?? ''), s]));
  const nowIso = new Date(now).toISOString();
  for (const s of next) {
    const old = prev.get(s.id);
    s.createdAt = old?.createdAt || nowIso;
    s.updatedAt = nowIso;
  }
  // Ignore generated updatedAt while comparing: it should advance only when the derived schema changes.
  const comparable = (schemas) => JSON.stringify(schemas.map(({ updatedAt, ...schema }) => schema));
  const stable = comparable(card?.schemas ?? []) === comparable(next);
  if (stable) return { changed: 0, schemas: next.length };
  card.schemas = next;
  return { changed: 1, schemas: next.length };
}

/** 渲染图式块：注入进记忆卡 prompt 的「稳定认知」一节。 */
export function renderSchemaBlock(schemas, cfg = DEFAULT_SCHEMA_CONFIG) {
  const list = normalizeSchemaList(schemas);
  if (!list.length) return '';
  const top = list.slice(0, Math.max(1, Math.round(Number(cfg.schemaTopN) || 1)));
  const lines = top.map((s) => `- ${s.centroid}（经历过 ${s.memberCount} 次，形成稳定印象）`);
  return `## 反复经历过的（稳定认知）\n${lines.join('\n')}`;
}

/** [localpatch:schema-venue-filter] 只在「成员全部对当前平台可见」时保留该簇。
 *
 *  背景：refreshSchemas 是拿 **全量记录** 聚类的（图式是跨场地的稳定认知），而注入块是按平台
 *  过滤的。原样渲染会把群聊/B站/桌宠里反复出现的事以「稳定认知」形式带进当前平台的提示词——
 *  比如「主人爱吃辣」这种 QQ 私事出现在 B站（公开）人格里。
 *
 *  口径从严（宁少不漏）：簇里只要有一个成员在当前平台不可见，整簇丢弃；不做「部分成员重算质心」，
 *  因为质心取自代表成员的原话，重算等于在图式层再写一遍可见性逻辑，容易和 visibleFor 漂移。
 *  代价：跨场地反复经历的事会各自成簇（可见性分开展示），而不是合成一条共同认知。 */
export function filterSchemasByVisible(schemas, visibleIds) {
  const allow = visibleIds instanceof Set
    ? visibleIds
    : new Set(Array.isArray(visibleIds) ? visibleIds : []);
  return normalizeSchemaList(schemas).filter((s) => s.memberIds.length > 0
    && s.memberIds.every((id) => allow.has(id)));
}
