/**
 * mind-model.js —— 三支柱（知识 / 情感 / 意志）+ 认知闭环 cognize
 *
 * 来源：情绪加权记忆系统设计稿 v40–v41（KnowledgeGraph / recall_for / cognize）。
 * 情感对象化（EmotionState·object_mood）已并入 liking.js（唯一「对象情感」真相源），
 * 本模块的 cognize 直接调用 liking / likingByLabel，不再另起状态。
 *
 * 纯逻辑、零 IO、零副作用（cognize 不改入参，只读 memories）。
 */

import { recallFor, DEFAULT_PURPOSE_CONFIG } from './recall-purpose.js?rev=20261224-v51-correction-note-retry';
import { liking, likingByLabel, targetOf } from './liking.js?rev=20261224-v51-correction-note-retry';
import { leanWithStance, deriveStanceFromPersona, composeDynamicStance } from './stance.js?rev=20261224-v51-correction-note-retry';

const clamp01 = (v) => (Number.isFinite(Number(v)) ? Math.min(1, Math.max(0, Number(v))) : 0);
// [localpatch:valence-consistency] 净效价口径统一走 liking.js 的 valenceNet（全仓唯一真相源）。
import { valenceNet } from './liking.js?rev=20261224-v51-correction-note-retry';
import { currentMemoryRecords } from './correction-state.js?rev=20261224-v51-correction-note-retry';

// ══════════════════════════════════════════════════════════════════════════
// 知识（世界模型）：三元组 (subj, rel, obj) + 传递推理。图是本地纯计算（可证伪），
// 不是黑盒 LLM——LLM 只负责抽三元组填图，推理沿图走。
// ══════════════════════════════════════════════════════════════════════════

/** 关系词配置：默认中文关系；isA 用于 can 的祖先链，can 是能力边，trait 是闭环学的属性边。 */
export const DEFAULT_RELATIONS = Object.freeze({ isA: '是一种', can: '可以', trait: '有属性' });

/**
 * 模板抽取：无 LLM 时的兜底。认「X是一种Y」「X是Y」→ {subj, rel:'是一种', obj}。
 * 认不出返回 null（宁可不知道，不瞎填）。
 */
export function templateExtract(text, relations = DEFAULT_RELATIONS) {
  const s = String(text ?? '');
  for (const sep of [relations.isA, '是']) {
    const i = s.indexOf(sep);
    if (i > 0) {
      const subj = s.slice(0, i).trim();
      const obj = s.slice(i + sep.length).trim();
      if (subj && obj) return { subj, rel: relations.isA, obj };
    }
  }
  return null;
}

/**
 * LLM 抽三元组：注入 complete(text, system) 完成函数（宿主接 DSH 模型），未配置返回 null。
 * 只负责抽取、不负责推理——图里的传递推理仍是本地纯计算。
 */
export function llmExtract(text, { complete = null } = {}) {
  if (typeof complete !== 'function') return null;
  const prompt = '从下面内容抽一条知识三元组，只输出 JSON：{"subj":"...","rel":"是一种|可以|属于|有属性","obj":"..."}\n' + text;
  const g = complete(prompt, '你是知识抽取器，只输出 JSON。');
  if (!g) return null;
  try {
    const d = JSON.parse(g);
    const t = { subj: d?.subj, rel: d?.rel, obj: d?.obj };
    return (t.subj && t.rel && t.obj) ? t : null;
  } catch {
    return null;
  }
}

export class KnowledgeGraph {
  constructor(relations = DEFAULT_RELATIONS) {
    this.relations = relations;
    this.triples = [];                 // [[subj, rel, obj], ...]
    this.idx = new Map();              // "subj\u0000rel" -> [obj, ...]
  }

  add(s, r, o) {
    const key = `${s}\u0000${r}`;
    if (!this.idx.has(key)) this.idx.set(key, []);
    const arr = this.idx.get(key);
    if (!arr.includes(o)) {
      arr.push(o);
      this.triples.push([s, r, o]);
    }
    return this;
  }

  get(s, r) {
    return this.idx.get(`${s}\u0000${r}`) ?? [];
  }

  /** 沿关系 r 传递闭包：s 传递可达的所有 o（最多 hops 跳）。 */
  infer(s, r, hops = 3) {
    const seen = [];
    let front = [s];
    for (let i = 0; i < hops; i += 1) {
      const next = [];
      for (const cur of front) {
        for (const o of this.get(cur, r)) {
          if (!seen.includes(o)) { seen.push(o); next.push(o); }
        }
      }
      front = next;
    }
    return seen;
  }

  /** s 能不能 verb：查 s 及「isA」祖先里谁「can verb」。 */
  can(s, verb) {
    const { isA, can } = this.relations;
    for (const a of [s, ...this.infer(s, isA)]) {
      if (this.get(a, can).includes(verb)) return true;
    }
    return false;
  }

  /**
   * 学一条知识：extractFn 抽三元组填图；未提供则走模板兜底（X是一种Y）。
   * extractFn 可绑 llmExtract(text, { complete })。返回填入的三元组或 null。
   */
  learn(text, { extractFn = null } = {}) {
    const fn = typeof extractFn === 'function' ? extractFn : (t) => templateExtract(t, this.relations);
    const t = fn(text);
    if (t && t.subj && t.rel && t.obj) {
      this.add(t.subj, t.rel, t.obj);
      return { subj: t.subj, rel: t.rel, obj: t.obj };
    }
    return null;
  }
}


// ══════════════════════════════════════════════════════════════════════════
// 知识图的持久化与学习（设计稿 v50 F1：让「知识」这根支柱真的有点东西）
//
// 为什么要这一层：KnowledgeGraph 此前只在测试里活着——生产链路（cognition-line →
// cognize）从来没传过 opts.kg，于是 shadow 记录里的 knowledge 恒为 null，三支柱里
// 「知识」一直是空的。
//
// 三条硬边界（写在代码里，不是口头约定）：
//   ① 存进**记忆卡自己的字段** card.knowledgeGraph，不另起文件——存储位置不动，就不算
//      「改变数据存放位置」的人工决策点（ROADMAP §4）。
//   ② 三元组**只进图、绝不进记忆权重**：本模块的函数没有一个会碰 weight/eValence。
//      LLM 只负责抽取（llmExtractAsync），推理沿图本地走（可证伪）。
//   ③ 有上限：默认 400 条边、每条 subj/obj 截到 40 字符。图是给小上下文模型当线索用的，
//      不是第二个记忆库；无限长会让提示词爆掉，也会让「知识」变噪音。
// ══════════════════════════════════════════════════════════════════════════

/** 知识图落卡时的形状（version 便于以后迁移）。cap 是硬上限，超出按 FIFO 丢最老的边。 */
export const KG_STORAGE_VERSION = 1;
export const KG_MAX_TRIPLES = 400;
export const KG_MAX_TERM_CHARS = 40;

function kgClipTerm(value) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > KG_MAX_TERM_CHARS ? s.slice(0, KG_MAX_TERM_CHARS) : s;
}

/** 图 → 可 JSON 化的对象（写进 card.knowledgeGraph）。 */
export function kgToJSON(kg, { learned = 0, at = null } = {}) {
  if (!kg || !Array.isArray(kg.triples)) return null;
  const triples = kg.triples
    .map((t) => [kgClipTerm(t?.[0]), String(t?.[1] ?? ''), kgClipTerm(t?.[2])])
    .filter((t) => t[0] && t[1] && t[2])
    .slice(-KG_MAX_TRIPLES);
  return {
    v: KG_STORAGE_VERSION,
    at: at ?? new Date().toISOString(),
    learned: Math.max(0, Number(learned) || 0),
    relations: { ...(kg.relations ?? DEFAULT_RELATIONS) },
    triples,
  };
}

/** 可 JSON 化的对象 → 图。坏数据一律当成空图（宁可不知道，不瞎填）。 */
export function kgFromJSON(data, relations = DEFAULT_RELATIONS) {
  const rel = (data && typeof data.relations === 'object' && data.relations) || relations;
  const kg = new KnowledgeGraph({ ...DEFAULT_RELATIONS, ...rel });
  const triples = Array.isArray(data?.triples) ? data.triples : [];
  for (const t of triples) {
    // 只收字符串三元组：数字/对象混进来会变成「1 是一种 2」这种脏边（有测试钉死）。
    if (!Array.isArray(t) || t.length < 3) continue;
    if (typeof t[0] !== 'string' || typeof t[1] !== 'string' || typeof t[2] !== 'string') continue;
    const subj = kgClipTerm(t[0]);
    const rel = t[1].trim();
    const obj = kgClipTerm(t[2]);
    if (subj && rel && obj) kg.add(subj, rel, obj);
  }
  return kg;
}

/**
 * 从一批记忆记录里学三元组（**同步、模板抽取、零模型**）。
 *
 * 只用 templateExtract（认「X是Y」）——睡眠巩固是同步的，异步 LLM 抽取进不来；
 * 而模板抽取的好处是「本地可证伪」：图里每条边都能指回一句原话。
 * 认不出就不填（templateExtract 返回 null 时直接跳过），绝不猜。
 *
 * @param {KnowledgeGraph} kg 就地填
 * @param {object[]} records 记忆记录
 * @param {{limit?: number, since?: number, minWeight?: number}} [opt]
 *   limit   最多看多少条（默认 200，按 lastSeenAt 新→旧）
 *   since   只要这个时间点之后动过的（毫秒；0/undefined = 不限）
 * @returns {{scanned: number, learned: number, triples: object[]}}
 */
export function learnFromRecords(kg, records, opt = {}) {
  const out = { scanned: 0, learned: 0, triples: [] };
  if (!kg || !Array.isArray(records)) return out;
  const limit = Math.max(0, Number(opt.limit ?? 200) || 0);
  const since = Number(opt.since) || 0;
  const pool = currentMemoryRecords(records)
    .filter((r) => r && typeof r === 'object')
    .filter((r) => {
      if (!since) return true;
      const ts = Date.parse(r.lastSeenAt || r.createdAt || '') || 0;
      return ts >= since;
    })
    .sort((a, b) => (Date.parse(b.lastSeenAt || b.createdAt || '') || 0) - (Date.parse(a.lastSeenAt || a.createdAt || '') || 0))
    .slice(0, limit);
  for (const record of pool) {
    out.scanned += 1;
    const text = String(record.gist ?? record.text ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const got = kg.learn(text);
    if (got) { out.learned += 1; out.triples.push(got); }
  }
  return out;
}

/**
 * 异步 LLM 抽取（宿主侧显式调用才跑，绝不自动挂在维护循环上）。
 * 与 llmExtract 的区别：llmExtract 要同步 complete；桥接的 llmLine.complete 是 Promise。
 * 抽出来的三元组由调用方决定加不加进图——本函数不写任何东西。
 */
export async function llmExtractAsync(text, { complete = null, relations = DEFAULT_RELATIONS } = {}) {
  if (typeof complete !== 'function') return null;
  const src = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!src) return null;
  const prompt = '从下面内容抽一条知识三元组，只输出 JSON：{"subj":"...","rel":"是一种|可以|属于|有属性","obj":"..."}\n' + src.slice(0, 800);
  let raw = null;
  try {
    raw = await complete(prompt, '你是知识抽取器，只输出 JSON。');
  } catch {
    return null;
  }
  if (!raw) return null;
  const s = String(raw).trim().replace(/^\`\`\`(?:json)?/i, '').replace(/\`\`\`$/, '').trim();
  const lo = s.indexOf('{');
  const hi = s.lastIndexOf('}');
  if (lo < 0 || hi <= lo) return null;
  try {
    const d = JSON.parse(s.slice(lo, hi + 1));
    const subj = kgClipTerm(d?.subj);
    const rel = String(d?.rel ?? '').trim();
    const obj = kgClipTerm(d?.obj);
    const allowed = new Set([relations.isA, relations.can, relations.trait, '属于']);
    if (!subj || !rel || !obj) return null;
    if (!allowed.has(rel)) return null;   // 只认白名单关系，避免模型自造边类型污染图
    return { subj, rel, obj };
  } catch {
    return null;
  }
}

/** 目标在本图里「是什么 / 能干什么」——cognize 用的同一口径，抽出来给探针/接口复用。 */
export function kgSnapshot(kg, target, relations = DEFAULT_RELATIONS) {
  if (!kg || !target) return null;
  const rel = kg.relations ?? relations;
  const isA = kg.infer(target, rel.isA);
  const can = [];
  for (const a of [target, ...isA]) can.push(...kg.get(a, rel.can));
  return { 是一种: isA, 可以: can };
}

// ══════════════════════════════════════════════════════════════════════════
// 情感（情绪对象化）：统一走 liking.js（派生、可审计，唯一真相源）。
//   liking(target, memories) → { Lp, Ln, net }（双效价「喜欢还是讨厌」）；
//   likingByLabel(target, memories) → { dims, dominant }（多情绪并存「什么情绪组合」）。
//   这里不再维护独立的 EmotionState / objectMood 状态。
// ══════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════
// 认知闭环 cognize：知识给上下文 → 意志按目的回想 → 情感反哺对象情绪 → 综合倾向。
// ══════════════════════════════════════════════════════════════════════════

// [localpatch:cognition-conclusion] 按目的把「趋近/回避」倾向翻译成一句话结论。
// 下游（cognition-line）不再需要自己 switch purpose 去猜 lean 是什么意思。
function conclusionFor(purpose, lean, recalledNet) {
  if (lean === '证据不足') return { direction: '证据不足', reason: 'no-matching-memories' };
  switch (purpose) {
    case 'decide': return { direction: lean, reason: '综合倾向（情绪+好感+立场）' };
    case 'answer': return { direction: recalledNet >= 0 ? '正面' : '负面', reason: '回想净效价' };
    case 'regulate': return { direction: recalledNet >= 0 ? '安抚' : '共情', reason: '回想净效价' };
    case 'predict': return { direction: recalledNet >= 0 ? '乐观' : '谨慎', reason: '回想净效价' };
    case 'plan': return { direction: lean, reason: '综合倾向（情绪+好感+立场）' };
    default: return { direction: lean, reason: '综合倾向' };
  }
}

export function cognize(query, purpose, memories, V_cur, target = null, opts = {}) {
  const kg = opts.kg ?? null;
  const cfg = opts.cfg ?? DEFAULT_PURPOSE_CONFIG;
  // 显式 stance 优先；否则从调用方传入的人格卡文本确定性推导；无文本则中立。
  const stanceSource = opts.stance ? { stance: opts.stance, evidence: {}, source: 'explicit-override' }
    : deriveStanceFromPersona(opts.personaText ?? '');
  const stance = stanceSource.stance;
  const dynamic = composeDynamicStance({
    baseline: stance,
    state: opts.dynamicStanceState ?? null,
    channel: opts.channel ?? 'qq-private',
    context: opts.context ?? {},
    now: opts.now ?? Date.now(),
    halfLifeMs: opts.stanceHalfLifeMs,
  });
  const out = {
    stance: dynamic.baseline,
    stanceEvidence: stanceSource.evidence,
    stanceSource: stanceSource.source,
    situationalStances: dynamic.candidates,
    dynamicStance: dynamic,
  };

  // ① 知识：目标是什么、能做什么
  if (target && kg) {
    const rel = kg.relations ?? DEFAULT_RELATIONS;
    const ancestors = kg.infer(target, rel.isA);
    const can = [];
    for (const a of [target, ...ancestors]) can.push(...kg.get(a, rel.can));
    out.knowledge = { 是一种: ancestors, 可以: can };
  }

  // ② 情感：先算对 target 的好感（回想会吃它——喜欢的人自动多想他的好）。
  //    把情感提到意志之前，因为「先有感受，感受再引导回忆」才符合认知闭环。
  if (target) {
    const lk = liking(target, memories, opts.likingCfg);
    const byLabel = likingByLabel(target, memories, opts.likingCfg);
    out.mood = { vp: lk.Lp, vn: lk.Ln, net: lk.net, dims: byLabel.dims, dominant: byLabel.dominant };
    // [localpatch:liking-feedback-trace] 累计量透传：供反馈记账（applyLikingFeedback）算好感 delta。
    // 下游拿 out.liking.{wp,wn,sum,net} 作为「反馈前」快照，反馈进来后 O(1) 算增量。
    out.liking = { wp: lk.wp, wn: lk.wn, sum: lk.sum, net: lk.net };
  }

  // ③ 意志：按目的回想（叠加好感偏置 κ·net·valence，κ 默认 0 = 向后兼容）。
  const pool = currentMemoryRecords(memories);
  const candidates = target ? pool.filter((m) => targetOf(m) === target) : pool;
  const picked = recallFor(purpose, candidates, cfg, {
    stance,
    lambda: opts.lambda,
    scoreKey: opts.scoreKey,
    likingNet: out.mood ? out.mood.net : 0,
    kappaLike: opts.kappaLike ?? 0,
  });
  out.recalled = picked.map((m) => (m?.gist ?? m?.text ?? m?.id ?? ''));
  // [localpatch:cognition-attribution] 「想起来」也要能回答「这是谁说的、还是我自己的」。
  //   之前只吐正文（gist），认知行就成了无主的原话——用户 2026-12-12 点过这句：
  //   「记忆卡的都带了名字，认知块里的 recalled 呢」。正文与归属分开给，
  //   由渲染侧（src/bridge/cognition-line.js）决定写不写前缀，这层不造中文。
  out.recalledRefs = picked.map((m) => ({
    text: String(m?.gist ?? m?.text ?? m?.id ?? ''),
    who: String(m?.isSelf === true ? '我' : (m?.speaker ?? '')).trim(),
  }));

  // ④ 综合倾向（决策）：回想净效价 + 对象好感 —— 所有目的都输出，不只 decide。
  const recalledNet = picked.length
    ? picked.reduce((s, m) => s + valenceNet(m), 0)
    : 0;
  if (picked.length) {
    // [localpatch:liking-net-relationship] relationship 用净好感 net（只取正），
    // 不再用 max(vp,vn)——「又爱又恨」和「纯喜欢」在 loyalty 上待遇不该一样。
    const relationship = out.mood ? Math.max(0, Number(out.mood.net) || 0) : 0;
    const benefit = Math.max(0, Number(opts.benefit) || 0);
    const care = Math.max(0, Number(opts.care) || 0);
    const creative = Math.max(0, Number(opts.creative) || 0);
    // [localpatch:full-signals] 补全立场 12 维剩余的 5 个信号（之前只传了 benefit/care/creative），
    // 让 fairness/autonomy/curiosity/tradition/longTermism 也能进决策。
    const fairness = Math.max(0, Number(opts.fairness) || 0);
    const autonomy = Math.max(0, Number(opts.autonomy) || 0);
    const curiosity = Math.max(0, Number(opts.curiosity) || 0);
    const tradition = Math.max(0, Number(opts.tradition) || 0);
    const longTermism = Math.max(0, Number(opts.longTermism) || 0);
    out.decision = leanWithStance({
      positive: out.mood ? out.mood.vp : Math.max(0, recalledNet),
      negative: out.mood ? out.mood.vn : Math.max(0, -recalledNet),
      relationship,
      benefit,
      care,
      creative,
      fairness,
      autonomy,
      curiosity,
      tradition,
      longTermism,
      // [localpatch:mood-in-decision] 当下心境 V_cur 进决策：心情好更趋近、心情差更回避。
      mood: Number(V_cur) || 0,
      isOwner: opts.isOwner === true,
    }, stance);
    out.lean = out.decision.tendency;
  } else {
    out.lean = '证据不足';
    out.decision = { tendency: '证据不足', reason: 'no-matching-memories' };
  }
  // [localpatch:cognition-conclusion] ⑤ 所有目的都带「按目的」的一句话结论，
  // 让决策层（下游）拿 lean + conclusion 就能直接行为化，不再只对 decide 生效。
  out.conclusion = conclusionFor(purpose, out.lean, recalledNet);
  // 情绪只形成暂时的主观印象，不写入事实知识图。
  if (target && picked.length) {
    out.impression = {
      target,
      kind: 'subjective-affect',
      net: recalledNet / picked.length,
      evidenceIds: picked.map((m) => m?.id).filter((id) => id != null),
    };
  }
  return out;
}
