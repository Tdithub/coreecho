// [localpatch:memory-find] 她「自己翻」的检索判据（2026-12-09 用户批「1可以接」）。
//
// 背景：CoreEcho 现在的召回**全是系统注入**（按 W/相关度算好了端给她），
// 她不能自己去找。对照 dsh-world 的 memory_find——那是她主动调用、按原话翻的工具。
// 两者手感不同：
//   系统注入 = 「我替你想起」 → 召回失败是她没印象
//   主动查找 = 「我自己去翻」 → 召回失败是她没找到，但过程是她的
// 我们缺后者。本模块只给**判据**（纯函数），文件/DB 读取归宿主。
//
// 检索语义（对齐已有人格卡「细节记不清就按原话翻一次」的口径）：
//   · 字面匹配，最多 5 个空白分隔的词；
//   · 一条文档命中 ≥1 个词就算命中；按「命中词数 → 时间」排序；
//   · missing 列出哪些词一条都没命中（帮她换词再试）；
//   · limit 默认 8、最多 8（和 dsh-world 一致：一次别倒出太多）；
//   · cursor 为不透明游标（这里是起始下标编码），资料变了由宿主比对版本后失效。

export const MEMORY_FIND_VERSION = 1;

export const DEFAULT_FIND_CONFIG = Object.freeze({
  maxTerms: 5,
  defaultLimit: 8,
  maxLimit: 8,
  maxQueryChars: 120,
});

const clampInt = (v, fb, lo, hi) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb;
};

/** 解析查询串：按空白切词、去重、限量。 */
export function parseFindQuery(query, config = {}) {
  const cfg = { ...DEFAULT_FIND_CONFIG, ...(config && typeof config === 'object' ? config : {}) };
  const raw = String(query ?? '').slice(0, cfg.maxQueryChars).trim();
  const terms = [];
  const seen = new Set();
  for (const t of raw.split(/\s+/)) {
    const w = t.trim();
    if (!w || seen.has(w)) continue;
    seen.add(w);
    terms.push(w);
    if (terms.length >= cfg.maxTerms) break;
  }
  return terms;
}

/** 编码/解码游标（不透明字符串，宿主原样回传）。 */
export function encodeCursor(offset) {
  const n = Math.max(0, Math.floor(Number(offset) || 0));
  return n <= 0 ? '' : String(n);
}
export function decodeCursor(cursor) {
  const n = Math.floor(Number(String(cursor ?? '').trim()));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

const normalizeDocTime = (doc) => {
  const t = Number(doc?.at);
  if (Number.isFinite(t) && t > 0) return t;
  const parsed = Date.parse(doc?.at ?? doc?.time ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * 在一批文档里按原话查找。
 * @param {object} opts
 * @param {string} opts.query 查询原话
 * @param {Array<{id?,kind,title?,text,at?,source?}>} opts.docs 待查文档（宿主读好后传入）
 * @param {string[]} [opts.kinds] 限定种类（diary/self/room/digest/conversation…）
 * @param {string[]} [opts.scenes] 限定场景（文档的 scene 字段；整理稿/会话可用）
 * @param {string[]} [opts.persons] 限定人物（文档的 persons 数组有交集即可）
 * @param {number} [opts.from] 起始时间（ms，左闭）
 * @param {number} [opts.to] 结束时间（ms，右开）
 * @param {number} [opts.limit]
 * @param {string} [opts.cursor]
 * @returns {{ hits: Array, total: number, remaining: number, nextCursor: string, missing: string[], terms: string[] }}
 */
export function findDocuments({
  query = '', docs = [], kinds = null, scenes = null, persons = null, from = 0, to = 0, limit, cursor = '', config = {},
} = {}) {
  const cfg = { ...DEFAULT_FIND_CONFIG, ...(config && typeof config === 'object' ? config : {}) };
  const terms = parseFindQuery(query, cfg);
  const kindSet = Array.isArray(kinds) && kinds.length ? new Set(kinds.map(String)) : null;
  // [localpatch:anchor-meta] 按场景/人物过滤：注入时朦胧，回溯时精确。
  const sceneSet = Array.isArray(scenes) && scenes.length ? new Set(scenes.map(String)) : null;
  const personSet = Array.isArray(persons) && persons.length ? new Set(persons.map(String)) : null;
  const offset = decodeCursor(cursor);
  const cap = clampInt(limit, cfg.defaultLimit, 1, cfg.maxLimit);

  if (!terms.length) {
    return { hits: [], total: 0, remaining: 0, nextCursor: '', missing: [], terms: [] };
  }

  const termHits = new Map(terms.map((t) => [t, 0]));
  const matched = [];
  for (const doc of Array.isArray(docs) ? docs : []) {
    if (!doc) continue;
    const kind = String(doc.kind ?? '');
    if (kindSet && !kindSet.has(kind)) continue;
    if (sceneSet) {
      const sc = String(doc.scene ?? '');
      if (!sceneSet.has(sc)) continue;
    }
    if (personSet) {
      const dp = Array.isArray(doc.persons) ? doc.persons.map(String) : [];
      if (!dp.some((x) => personSet.has(x))) continue;
    }
    const at = normalizeDocTime(doc);
    if (from > 0 && at && at < from) continue;
    if (to > 0 && at && at >= to) continue;
    const text = String(doc.text ?? '');
    if (!text) continue;
    const hitTerms = [];
    for (const t of terms) {
      if (text.includes(t)) {
        hitTerms.push(t);
        termHits.set(t, termHits.get(t) + 1);
      }
    }
    if (!hitTerms.length) continue;
    matched.push({
      id: doc.id ?? '',
      kind,
      title: String(doc.title ?? '').slice(0, 40),
      source: doc.source ?? '',
      at,
      // 命中词数优先，其次时间（新的靠前）
      score: hitTerms.length,
      matches: hitTerms,
      // 命中行片段：第一个命中词附近，帮她认出来是哪一段
      snippet: snippetOf(text, hitTerms[0]),
    });
  }

  matched.sort((a, b) => (b.score - a.score) || (b.at - a.at));
  const total = matched.length;
  const page = matched.slice(offset, offset + cap);
  const nextOffset = offset + page.length;
  const missing = terms.filter((t) => termHits.get(t) === 0);
  return {
    hits: page,
    total,
    remaining: Math.max(0, total - nextOffset),
    nextCursor: nextOffset < total ? encodeCursor(nextOffset) : '',
    missing,
    terms,
  };
}

function snippetOf(text, term, span = 60) {
  const idx = text.indexOf(term);
  if (idx < 0) return String(text).slice(0, span);
  const start = Math.max(0, idx - Math.floor(span / 3));
  return `${start > 0 ? '…' : ''}${String(text).slice(start, start + span)}`;
}
