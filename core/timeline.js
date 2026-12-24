/**
 * core/timeline.js — 设计稿 §14 时间、因果与预测（机制层）。
 *
 * 把「记忆是活的」落成四条纯函数，全部零 IO、零平台概念、依赖注入：
 *   · 时间链  linkTimeChain —— prev_id/next_id 链表（按 createdAt 排序），时间锚点 + 时间线；
 *   · 因果链  linkCausal     —— caused_by_id / causal_next_id（A 导致 B）；
 *   · 走链    walkChain      —— 沿因果链(优先)或时间链推 steps 步；
 *   · 预测    predict        —— 检索最相关记忆后，沿链推演「预期接下来会怎样」；
 *   · 首因/近因 primacyBoost / recencyBoost —— §14 的两个时序偏置。
 *
 * 字段用 camelCase（与 memory-card 记录 createdAt/lastSeenAt 一致）：
 *   prevId / nextId / causedByIds / causalNextIds
 * 这些是「派生字段」，由本模块现算，不写进记录本体（记录本体仍是唯一真相）。
 */
import { textSimilarity } from './associative-network.js?rev=20261224-v51-correction-note-retry';

export const TIMELINE_VERSION = 1;

const idOf = (r) => {
  if (r == null) return '';
  if (typeof r === 'string') return r;
  return String(r.id ?? '');
};
const tsOf = (r) => Number(r?.createdAt) || 0;

/** 时间链：按 createdAt 升序，给每条记录挂 prevId/nextId。返回新数组，不改入参。 */
export function linkTimeChain(records) {
  const list = Array.isArray(records) ? records : [];
  const sorted = [...list].sort((a, b) => tsOf(a) - tsOf(b));
  return sorted.map((r, i) => ({
    ...r,
    prevId: i > 0 ? idOf(sorted[i - 1]) : null,
    nextId: i < sorted.length - 1 ? idOf(sorted[i + 1]) : null,
  }));
}

/**
 * 因果链：根据显式因果对挂 causedByIds / causalNextIds。
 * links 形如 [{ causeId, effectId }]（也兼容 causedById/causalNextId 命名）。
 */
export function linkCausal(records, links = []) {
  const list = Array.isArray(records) ? records : [];
  const causalNext = new Map();
  const causedBy = new Map();
  for (const l of (Array.isArray(links) ? links : [])) {
    const cause = idOf(l?.causeId ?? l?.causedById);
    const effect = idOf(l?.effectId ?? l?.causalNextId);
    if (!cause || !effect) continue;
    if (!causalNext.has(cause)) causalNext.set(cause, []);
    if (!causalNext.get(cause).includes(effect)) causalNext.get(cause).push(effect);
    if (!causedBy.has(effect)) causedBy.set(effect, []);
    if (!causedBy.get(effect).includes(cause)) causedBy.get(effect).push(cause);
  }
  return list.map((r) => {
    const id = idOf(r);
    return {
      ...r,
      causedByIds: causedBy.get(id) ?? [],
      causalNextIds: causalNext.get(id) ?? [],
    };
  });
}

/** 沿链走 steps 步：因果链优先，否则时间链（nextId）。返回命中的记录数组。 */
export function walkChain(records, startId, { steps = 1, causalFirst = true } = {}) {
  const byId = new Map((Array.isArray(records) ? records : []).map((r) => [idOf(r), r]));
  const out = [];
  let cur = byId.get(String(startId));
  if (!cur) return out;
  const n = Math.max(0, Math.min(100, Math.round(Number(steps) || 0)));
  for (let i = 0; i < n; i += 1) {
    const causal = cur.causalNextIds && cur.causalNextIds.length ? cur.causalNextIds[0] : null;
    const nextId = causalFirst && causal ? causal : cur.nextId;
    if (!nextId) break;
    cur = byId.get(String(nextId));
    if (!cur) break;
    out.push(cur);
  }
  return out;
}

/**
 * 预测：找与 cue 最相关的记忆（相似度打分），沿因果链(优先)/时间链往后推 steps 步。
 * @returns { status:'ok'|'no-match'|'no-similarity', anchor?, expected }
 */
export function predict(cue, records, { similarity, steps = 1, causalFirst = true } = {}) {
  const linked = linkTimeChain(records);
  if (!linked.length) return { status: 'no-match', expected: [] };
  const sim = typeof similarity === 'function' ? similarity : textSimilarity;
  let best = null;
  let bestScore = -Infinity;
  for (const r of linked) {
    const s = Number(sim(cue, String(r?.text ?? r?.title ?? ''))) || 0;
    if (s > bestScore) { bestScore = s; best = r; }
  }
  if (!best) return { status: 'no-match', expected: [] };
  const expected = walkChain(linked, idOf(best), { steps, causalFirst });
  return { status: 'ok', anchor: best, expected };
}

/** 首因效应：最早 K 条记录 W 加成（§14 首因，返回按索引的加成映射或新数组）。 */
export function primacyBoost(records, { k = 5, boost = 0.2 } = {}) {
  const list = Array.isArray(records) ? records : [];
  const sorted = [...list].sort((a, b) => tsOf(a) - tsOf(b));
  const K = Math.max(0, Math.round(Number(k) || 0));
  const b = Number(boost) || 0;
  return sorted.map((r, i) => (i < K ? { ...r, weight: (Number(r.weight) || 0) + b } : r));
}

/** 近因效应：按 age 指数衰减的检索偏置（§14 近因，纯函数返回 logit 偏置值）。 */
export function recencyBoost(ageMs, { kappa = 0.15, tau = 7 * 24 * 3600 * 1000 } = {}) {
  const age = Math.max(0, Number(ageMs) || 0);
  const k = Number(kappa) || 0;
  const t = Math.max(1, Number(tau) || 1);
  return k * Math.exp(-age / t);
}
