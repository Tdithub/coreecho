/**
 * user-model.js — 她自己写的“用户认知卡”（关于眼前这个人，默认主人）。
 *
 * 目标：跨会话、跨时间，从记忆和事件里沉淀出“这是个什么样的人、喜欢/不喜欢什么”，
 * 而不是只记得最近几句。与 person-card.js 的区别：
 *   · person-card.js 只用当前 conversationKey 的记录，回答“此刻面前是谁”；
 *   · 本模块跨会话聚合，回答“长期相处下来，我认为你是个什么样的人”。
 *
 * 原则（延续证据边界）：
 *   · 一切条目都带 evidenceIds，逐字引文必须来自记忆原文，编造的丢弃；
 *   · 每条目区分 稳定(stable) / 近期(recent) / 假设(hypothesis)；
 *   · 模型提案先标 hypothesis，需显式确认后才按证据评级为 stable/recent；
 *   · 只读优先：不自动写人格卡、不改记忆权重、不绕过渠道 scope；
 *   · 长期稳定偏好与近期印象分开；冲突(tensions)只报告不消解。
 *
 * 纯逻辑模块：不读文件、不碰网络；持久化与注入由宿主决定。
 */

const clamp01 = (v, fb = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fb;
};
const timeOf = (iso, fb = 0) => {
  const t = typeof iso === 'number' ? iso : Date.parse(String(iso ?? ''));
  return Number.isFinite(t) ? t : Number(fb);
};

export const USER_MODEL_VERSION = 1;
export const DAY_MS = 24 * 3600 * 1000;
export const USER_ENTRY_KINDS = Object.freeze(['preference', 'dislike', 'trait', 'fact', 'boundary']);
export const USER_ENTRY_STATUS = Object.freeze(['stable', 'recent', 'hypothesis']);

export const DEFAULT_USER_MODEL_CONFIG = Object.freeze({
  minOccurrencesStable: 2,  // 稳定偏好：至少几条独立证据
  minSpanDaysStable: 7,     // 稳定偏好：证据至少跨越几天
  minConfidenceStable: 0.6, // 稳定偏好：平均置信度下限
  recentDays: 14,           // 近 14 天算“近期”
  maxEntries: 40,
  maxEvidencePerEntry: 12,
  maxTensions: 20,
});

export function normalizeUserModelConfig(raw) {
  const d = DEFAULT_USER_MODEL_CONFIG;
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const num = (v, fb, lo, hi) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fb);
  return {
    minOccurrencesStable: Math.round(num(src.minOccurrencesStable, d.minOccurrencesStable, 1, 100)),
    minSpanDaysStable: num(src.minSpanDaysStable, d.minSpanDaysStable, 0, 3650),
    minConfidenceStable: num(src.minConfidenceStable, d.minConfidenceStable, 0, 1),
    recentDays: num(src.recentDays, d.recentDays, 1, 3650),
    maxEntries: Math.round(num(src.maxEntries, d.maxEntries, 1, 200)),
    maxEvidencePerEntry: Math.round(num(src.maxEvidencePerEntry, d.maxEvidencePerEntry, 1, 50)),
    maxTensions: Math.round(num(src.maxTensions, d.maxTensions, 0, 100)),
  };
}

export function emptyUserModel(subject) {
  return {
    version: USER_MODEL_VERSION,
    subject: { id: String(subject?.id ?? 'owner'), name: String(subject?.name ?? '') },
    updatedAt: '',
    entries: [],
    tensions: [],
  };
}

export function normalizeUserModel(raw) {
  const base = emptyUserModel(raw?.subject);
  if (!raw || typeof raw !== 'object') return base;
  const entries = (Array.isArray(raw.entries) ? raw.entries : []).map((e) => ({
    id: String(e?.id ?? '').trim(),
    kind: USER_ENTRY_KINDS.includes(e?.kind) ? e.kind : 'trait',
    label: String(e?.label ?? '').slice(0, 60),
    statement: String(e?.statement ?? '').slice(0, 400),
    status: USER_ENTRY_STATUS.includes(e?.status) ? e.status : 'hypothesis',
    confidence: clamp01(e?.confidence),
    evidenceIds: (Array.isArray(e?.evidenceIds) ? e.evidenceIds : []).map(String).filter(Boolean).slice(0, 50),
    scope: ['qq', 'bili', 'shared', 'pet', 'global'].includes(e?.scope) ? e.scope : 'global',
    source: String(e?.source ?? 'derived').slice(0, 20),
    // 逐字引文：设计里「引文必须来自记忆原文」的凭据，读写往返不能丢（2026-12-04 修）。
    quote: String(e?.quote ?? '').slice(0, 600),
    firstSeenAt: String(e?.firstSeenAt ?? ''),
    lastSeenAt: String(e?.lastSeenAt ?? ''),
    occurrences: Math.max(0, Math.round(Number(e?.occurrences) || 0)),
    spanDays: Math.max(0, Number(e?.spanDays) || 0),
  })).filter((e) => e.id && (e.label || e.statement)).slice(0, 200);
  const tensions = (Array.isArray(raw.tensions) ? raw.tensions : []).map((t) => ({
    entryIds: (Array.isArray(t?.entryIds) ? t.entryIds : []).map(String).filter(Boolean),
    explanation: String(t?.explanation ?? '').slice(0, 400),
    status: t?.status === 'resolved' ? 'resolved' : 'needs-clarification',
  })).filter((t) => t.entryIds.length >= 2 && t.explanation).slice(0, 100);
  return { ...base, updatedAt: String(raw.updatedAt ?? ''), entries, tensions };
}

/** 从记忆记录里挑出“关于 subject”的可用证据（跨会话；过滤 sensitive / forgotten）。 */
export function collectSubjectSignals(records, subjectId = 'owner') {
  const sid = String(subjectId ?? 'owner');
  const out = [];
  for (const rec of (Array.isArray(records) ? records : [])) {
    if (!rec || rec.sensitive === true || rec.clarity === 'forgotten') continue;
    const tags = Array.isArray(rec.tags) ? rec.tags : [];
    const isSubject = (sid === 'owner' && tags.includes('owner'))
      || String(rec.target ?? '') === sid
      || String(rec.speaker ?? '') === sid;
    if (!isSubject) continue;
    const text = String(rec.text ?? '');
    const title = String(rec.title ?? '');
    if (!text && !title) continue;
    out.push({
      id: String(rec.id ?? `sig_${out.length}`),
      quote: (text || title).slice(0, 600),
      title: title.slice(0, 100),
      text,
      scope: ['qq', 'bili', 'shared', 'pet'].includes(rec.scope) ? rec.scope : 'shared',
      platform: String(rec.platform ?? ''),
      confidence: clamp01(rec.confidence),
      weight: Number(rec.weight) || 0,
      importance: Number(rec.importance) || 0,
      emotional: rec.emotional === true,
      tags: tags.slice(0, 20),
      createdAt: timeOf(rec.createdAt),
      lastSeenAt: timeOf(rec.lastSeenAt, rec.createdAt),
    });
  }
  return out;
}

/** 确定性证据库存：给模型提案与稳定度判定当输入。 */
export function buildSignalInventory(records, subjectId = 'owner', now = Date.now()) {
  const signals = collectSubjectSignals(records, subjectId);
  const timestamps = signals.map((s) => Math.max(s.createdAt, s.lastSeenAt)).filter((t) => t > 0);
  const first = timestamps.length ? Math.min(...timestamps) : 0;
  const last = timestamps.length ? Math.max(...timestamps) : 0;
  const scopes = {};
  for (const s of signals) scopes[s.scope] = (scopes[s.scope] || 0) + 1;
  // 反复出现的短语（跨会话稳定性线索，纯规则、可审计）。
  const phraseCount = new Map();
  for (const s of signals) {
    const norm = s.text.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (norm.length >= 4) phraseCount.set(norm, (phraseCount.get(norm) || 0) + 1);
  }
  const recurringPhrases = [...phraseCount.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([phrase, count]) => ({ phrase, count }));
  return { subjectId: String(subjectId), signalCount: signals.length, scopes, firstSeenAt: first, lastSeenAt: last, spanDays: first && last ? Math.max(0, Math.floor((last - first) / DAY_MS)) : 0, recurringPhrases, signals };
}

/** 校验模型提案：entry 引文必须逐字来自某条 signal；张力必须引用至少两条有效 entry。 */
export function validateUserProposals(model, signals, proposal) {
  const inventory = Array.isArray(signals) ? signals : (signals?.signals ?? []);
  const sourceByText = inventory.map((s) => `${s.title}\n${s.text}\n${s.quote}`);
  const srcById = new Map(inventory.map((s) => [s.id, s]));
  const entries = [];
  const ids = new Set();
  let rejected = 0;
  for (const item of (Array.isArray(proposal?.entries) ? proposal.entries : [])) {
    const id = String(item?.id ?? '').trim();
    const kind = USER_ENTRY_KINDS.includes(item?.kind) ? item.kind : 'trait';
    const label = String(item?.label ?? '').trim().slice(0, 60);
    const statement = String(item?.statement ?? '').trim().slice(0, 400);
    const evidenceIds = (Array.isArray(item?.evidenceIds) ? item.evidenceIds : []).map(String).filter(Boolean);
    const quote = typeof item?.quote === 'string' ? item.quote : '';
    const quoteOk = quote.length > 0 && quote.length <= 600 && sourceByText.some((t) => t.includes(quote));
    const validEvidence = evidenceIds.filter((eid) => srcById.has(eid)).slice(0, 50);
    if (!id || ids.has(id) || !(label || statement) || !quoteOk || validEvidence.length === 0) {
      rejected += 1;
      continue;
    }
    ids.add(id);
    entries.push({
      id, kind, label, statement,
      status: 'hypothesis',
      confidence: clamp01(item?.confidence),
      evidenceIds: validEvidence,
      scope: ['qq', 'bili', 'shared', 'pet', 'global'].includes(item?.scope) ? item.scope : 'global',
      source: 'model-proposed',
      quote,
      firstSeenAt: '', lastSeenAt: '', occurrences: 0, spanDays: 0,
    });
  }
  const tensions = [];
  for (const t of (Array.isArray(proposal?.tensions) ? proposal.tensions : [])) {
    const entryIds = (Array.isArray(t?.entryIds) ? t.entryIds : []).map(String).filter(Boolean);
    const explanation = String(t?.explanation ?? '').trim().slice(0, 400);
    if (entryIds.length < 2 || new Set(entryIds).size !== entryIds.length || !entryIds.every((id) => ids.has(id)) || !explanation) {
      rejected += 1;
      continue;
    }
    tensions.push({ entryIds, explanation, status: 'needs-clarification' });
  }
  return { status: entries.length || tensions.length ? 'ok' : 'empty', entries, tensions, rejected };
}

/** 纯规则稳定度评级：按 evidence 的独立次数 / 时间跨度 / 置信度。 */
export function assessStability(entry, signals, now = Date.now(), config = DEFAULT_USER_MODEL_CONFIG) {
  const cfg = normalizeUserModelConfig(config);
  const inventory = Array.isArray(signals) ? signals : (signals?.signals ?? []);
  const byId = new Map(inventory.map((s) => [s.id, s]));
  const evidence = (entry.evidenceIds || []).map((id) => byId.get(id)).filter(Boolean);
  const times = evidence.map((s) => Math.max(s.createdAt, s.lastSeenAt)).filter((t) => t > 0);
  const first = times.length ? Math.min(...times) : 0;
  const last = times.length ? Math.max(...times) : 0;
  const spanDays = first && last ? Math.max(0, Math.floor((last - first) / DAY_MS)) : 0;
  const occurrences = evidence.length;
  const confidence = evidence.length
    ? evidence.reduce((sum, s) => sum + clamp01(s.confidence), 0) / evidence.length
    : clamp01(entry.confidence);
  let status = 'hypothesis';
  if (occurrences >= cfg.minOccurrencesStable && spanDays >= cfg.minSpanDaysStable && confidence >= cfg.minConfidenceStable) {
    status = 'stable';
  } else if (last > 0 && now - last <= cfg.recentDays * DAY_MS) {
    status = 'recent';
  }
  return { ...entry, status, confidence, occurrences, spanDays, firstSeenAt: first ? new Date(first).toISOString() : '', lastSeenAt: last ? new Date(last).toISOString() : '' };
}

/** 合并模型提案到模型里（默认全为 hypothesis，未确认不评级）。 */
export function applyUserProposals(model, proposal, { assess = false } = {}) {
  const base = normalizeUserModel(model);
  const sanitized = (entry) => ({
    id: String(entry?.id ?? '').trim(),
    kind: USER_ENTRY_KINDS.includes(entry?.kind) ? entry.kind : 'trait',
    label: String(entry?.label ?? '').slice(0, 60),
    statement: String(entry?.statement ?? '').slice(0, 400),
    status: 'hypothesis', // 提案一律 hypothesis，确认后才评级
    confidence: clamp01(entry?.confidence),
    evidenceIds: (Array.isArray(entry?.evidenceIds) ? entry.evidenceIds : []).map(String).filter(Boolean).slice(0, 50),
    scope: ['qq', 'bili', 'shared', 'pet', 'global'].includes(entry?.scope) ? entry.scope : 'global',
    source: 'model-proposed',
    quote: String(entry?.quote ?? '').slice(0, 600),
    firstSeenAt: '', lastSeenAt: '', occurrences: 0, spanDays: 0,
  });
  const merged = [...base.entries];
  for (const raw of (Array.isArray(proposal?.entries) ? proposal.entries : [])) {
    const entry = sanitized(raw);
    if (!entry.id || !(entry.label || entry.statement)) continue;
    const idx = merged.findIndex((e) => e.id === entry.id);
    if (idx >= 0) merged[idx] = entry; else merged.push(entry);
  }
  const tensions = (Array.isArray(proposal?.tensions) ? proposal.tensions : []).map((t) => ({
    entryIds: (Array.isArray(t?.entryIds) ? t.entryIds : []).map(String).filter(Boolean),
    explanation: String(t?.explanation ?? '').slice(0, 400),
    status: 'needs-clarification',
  })).filter((t) => t.entryIds.length >= 2 && t.explanation);
  return { ...base, entries: merged.slice(0, 200), tensions: [...base.tensions, ...tensions].slice(0, 100), updatedAt: new Date().toISOString() };
}

/** 显式确认才把 hypothesis 升为 stable/recent（慢更新）。 */
export function confirmUserEntry(model, entryId, { confirmed = false, signals = [], now = Date.now(), config = DEFAULT_USER_MODEL_CONFIG } = {}) {
  const base = normalizeUserModel(model);
  const idx = base.entries.findIndex((e) => e.id === entryId);
  if (idx < 0) return { model: base, applied: false, reason: 'entry-not-found' };
  if (confirmed !== true) return { model: base, applied: false, reason: 'explicit-confirm-required' };
  const assessed = assessStability(base.entries[idx], signals, now, config);
  const entries = [...base.entries];
  entries[idx] = { ...assessed, source: 'confirmed', status: assessed.status === 'hypothesis' ? 'recent' : assessed.status };
  return { model: { ...base, entries, updatedAt: new Date().toISOString() }, applied: true, reason: 'confirmed' };
}

/** 读取用户认知卡文件（注入 fs，便于测试；读不到返回空卡，绝不抛）。 */
export function readUserModel(file, fsMod) {
  if (!file || !fsMod) return emptyUserModel({ id: 'owner' });
  try {
    const raw = JSON.parse(fsMod.readFileSync(file, 'utf8'));
    return normalizeUserModel(raw);
  } catch {
    return emptyUserModel({ id: 'owner' });
  }
}

/** 原子写用户认知卡（注入 fs；tmp + rename）。失败返回 {ok:false,error}，不抛。 */
export function writeUserModel(file, model, fsMod) {
  if (!file || !fsMod) return { ok: false, error: 'missing-file-or-fs' };
  const data = normalizeUserModel(model);
  const payload = JSON.stringify({ ...data, updatedAt: new Date().toISOString() }, null, 2);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fsMod.writeFileSync(tmp, payload, 'utf8');
    fsMod.renameSync(tmp, file);
    return { ok: true };
  } catch (error) {
    try { fsMod.unlinkSync(tmp); } catch {}
    return { ok: false, error: String(error?.message ?? error) };
  }
}

/** 跨渠道互相印证：同一条目在 ≥2 个不同渠道有独立证据 → 建议提升为 shared（只建议，不改）。 */
export function crossChannelCorroboration(model, signals) {
  const base = normalizeUserModel(model);
  const inventory = Array.isArray(signals) ? signals : (signals?.signals ?? []);
  const byId = new Map(inventory.map((s) => [s.id, s]));
  const suggestions = [];
  for (const entry of base.entries) {
    const channels = new Set();
    for (const eid of entry.evidenceIds) {
      const sig = byId.get(eid);
      if (sig && sig.scope && sig.scope !== 'shared' && sig.scope !== 'global') channels.add(sig.scope);
    }
    if (channels.size >= 2) suggestions.push({ entryId: entry.id, label: entry.label || entry.statement, channels: [...channels], suggestion: 'promote-shared' });
  }
  return suggestions;
}

/** 显式确认 + 确认非敏感，才把条目范围提升为 shared/global（隐私内容不自动外扩）。 */
export function promoteScope(model, entryId, { to = 'shared', confirmed = false, nonSensitive = false } = {}) {
  const base = normalizeUserModel(model);
  const idx = base.entries.findIndex((e) => e.id === entryId);
  if (idx < 0) return { model: base, applied: false, reason: 'entry-not-found' };
  if (confirmed !== true) return { model: base, applied: false, reason: 'explicit-confirm-required' };
  if (nonSensitive !== true) return { model: base, applied: false, reason: 'non-sensitive-required' };
  if (!['shared', 'global'].includes(to)) return { model: base, applied: false, reason: 'invalid-target-scope' };
  const entries = [...base.entries];
  entries[idx] = { ...entries[idx], scope: to, source: 'scope-promoted' };
  return { model: { ...base, entries, updatedAt: new Date().toISOString() }, applied: true, reason: 'promoted' };
}

/** 渲染：按渠道 scope 过滤，按 稳定→近期→假设、置信度降序，拼成一小段注入块。 */
export function renderUserCard(model, { scope = 'qq', maxChars = 800, includeStatus = true } = {}) {
  const base = normalizeUserModel(model);
  const visible = base.entries.filter((e) => e.scope === 'global' || e.scope === scope || e.scope === 'shared');
  const rank = { stable: 0, recent: 1, hypothesis: 2 };
  const sorted = visible.sort((a, b) => (rank[a.status] - rank[b.status]) || (b.confidence - a.confidence) || (b.spanDays - a.spanDays));
  const lines = [];
  for (const e of sorted) {
    const statusLabel = includeStatus ? ({ stable: '稳定', recent: '近期', hypothesis: '推测' })[e.status] : '';
    lines.push(`- ${e.label || e.statement}${statusLabel ? `（${statusLabel}）` : ''}`);
  }
  const text = lines.join('\n');
  return text.slice(-Math.max(100, Number(maxChars) || 800));
}
